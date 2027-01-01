import type { CategorizedCommands } from '@bkd/shared'
import { setAppSetting } from '@/db/helpers'
import { refreshSlashCommandsCacheForEngine, slashCommandsKey } from '@/engines/issue/queries'
import type { ManagedProcess } from '@/engines/issue/types'
import { normalizeStream } from '@/engines/logs'
import type { EngineType, NormalizedLogEntry } from '@/engines/types'
import { logger } from '@/logger'
import {
  isCancelledNoiseEntry,
  isTurnCompletionEntry,
  isTurnRestartEntry,
  readBackgroundTaskIds,
} from './classification'

const MAX_IO_LOG_CHARS = 1200
const IO_LOG_ENABLED = (process.env.LOG_EXECUTOR_IO ?? '1') !== '0'

function clipForLog(input: string): string {
  if (input.length <= MAX_IO_LOG_CHARS) return input
  return `${input.slice(0, MAX_IO_LOG_CHARS)}...<truncated:${input.length - MAX_IO_LOG_CHARS}>`
}

async function saveCategorizedCommandsToSettings(
  engineType: EngineType,
  categorized: CategorizedCommands,
): Promise<void> {
  if (
    categorized.commands.length === 0 &&
    categorized.agents.length === 0 &&
    categorized.plugins.length === 0
  ) {
    return
  }
  await setAppSetting(slashCommandsKey(engineType), JSON.stringify(categorized))
  await refreshSlashCommandsCacheForEngine(engineType)
}

/** Turn lifecycle signals the stream carries, handled by the issue engine. */
export interface TurnStreamHooks {
  onTurnCompleted: (queuedTurnCount?: number) => void
  onSessionState: (state: 'idle' | 'running' | 'requires_action') => void
  /** The CLI's live background task set changed (full list, `[]` when drained). */
  onBackgroundTasks: (taskIds: string[]) => void
  /** The CLI started another turn on this process. */
  onTurnRestarted: () => void
}

export interface StreamCallbacks extends TurnStreamHooks {
  getManaged: () => ManagedProcess | undefined
  getTurnIndex: () => number
  onEntry: (entry: NormalizedLogEntry) => void
  onExternalSessionId?: (id: string) => Promise<void>
  onStreamError: (error: unknown) => void
}

// ---------- Helpers ----------

function pushStderrEntry(
  content: string,
  turnIndex: number,
  onEntry: (entry: NormalizedLogEntry) => void,
): void {
  const entry: NormalizedLogEntry = {
    entryType: 'error-message',
    content,
    turnIndex,
    timestamp: new Date().toISOString(),
    metadata: { source: 'stderr' },
  }
  onEntry(entry)
}

// ---------- Stream consumers ----------

export async function consumeStream(
  executionId: string,
  issueId: string,
  stream: ReadableStream<Uint8Array>,
  parser: (line: string) => NormalizedLogEntry | NormalizedLogEntry[] | null,
  callbacks: StreamCallbacks,
): Promise<void> {
  try {
    for await (const rawEntry of normalizeStream(stream, parser)) {
      try {
        const managed = callbacks.getManaged()
        if (!managed) break
        managed.lastActivityAt = new Date()
        // Clear stall state if activity resumed (CLI recovered on its own or after interrupt)
        if (managed.stallDetectedAt) managed.stallDetectedAt = undefined
        if (managed.stallProbeAt) managed.stallProbeAt = undefined
        if (rawEntry.metadata?.subtype === 'heartbeat') continue
        const turnIdx = callbacks.getTurnIndex()

        const entry: NormalizedLogEntry = {
          ...rawEntry,
          turnIndex: turnIdx,
          timestamp: rawEntry.timestamp ?? new Date().toISOString(),
        }

        // Extract categorized commands from SDK init message
        if (entry.entryType === 'system-message' && entry.metadata?.subtype === 'init') {
          const meta = entry.metadata
          managed.slashCommands = Array.isArray(meta.slashCommands) ?
              (meta.slashCommands as string[]) :
              []
          managed.agents = Array.isArray(meta.agents) ? (meta.agents as string[]) : []
          managed.plugins = Array.isArray(meta.plugins) ?
              (meta.plugins as Array<{ name: string, path: string }>) :
              []
          void saveCategorizedCommandsToSettings(managed.engineType, {
            commands: managed.slashCommands,
            agents: managed.agents,
            plugins: managed.plugins,
          })
        }

        // Claude may emit execution noise after interrupt (e.g. request aborted /
        // rust-analyzer crash). Suppress noise entries within 5s of the last interrupt.
        const recentInterrupt =
          managed.lastInterruptAt && Date.now() - managed.lastInterruptAt.getTime() < 5000
        if (recentInterrupt && isCancelledNoiseEntry(entry)) {
          if (isTurnCompletionEntry(entry)) {
            callbacks.onTurnCompleted()
          }
          continue
        }

        // State frames are internal signals. Keep them out of chat and storage.
        if (entry.metadata?.subtype === 'session_state_changed') {
          const state = entry.metadata.state
          if (!entry.metadata.subagent && (state === 'idle' || state === 'running' || state === 'requires_action')) {
            callbacks.onSessionState(state)
          }
          continue
        }

        // Turn lifecycle state is read by the settle path below, so update it
        // before the entry is emitted.
        const backgroundTaskIds = readBackgroundTaskIds(entry)
        if (backgroundTaskIds) callbacks.onBackgroundTasks(backgroundTaskIds)
        if (isTurnRestartEntry(entry)) callbacks.onTurnRestarted()
        if (entry.metadata?.subtype === 'thread_active') continue

        if (entry.externalSessionId) await callbacks.onExternalSessionId?.(entry.externalSessionId)
        callbacks.onEntry(entry)

        if (!managed.process?.settleOnExit && isTurnCompletionEntry(entry)) {
          const queued = entry.metadata?.queuedTurnCount
          callbacks.onTurnCompleted(typeof queued === 'number' ? queued : undefined)
        }
      } catch (entryError) {
        // Log and skip this entry — do not kill the stream consumer.
        // The stream is still readable; only the callback processing failed.
        logger.error({ issueId, executionId, entryError }, 'consume_stream_entry_processing_error')
      }
    }
    // Stream ended normally (process closed stdout)
    logger.info({ issueId, executionId }, 'consume_stream_ended')
  } catch (error) {
    // Stream itself errored (reader.read() failed) — not recoverable
    logger.warn({ issueId, executionId, err: error }, 'consume_stream_error')
    callbacks.onStreamError(error)
  }
}

export async function consumeStderr(
  executionId: string,
  issueId: string,
  stream: ReadableStream<Uint8Array>,
  callbacks: Pick<StreamCallbacks, 'getManaged' | 'getTurnIndex' | 'onEntry'>,
): Promise<void> {
  const reader = stream.getReader()
  try {
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''

      for (const line of lines) {
        if (!line.trim()) continue
        if (IO_LOG_ENABLED) {
          logger.debug({ stream: 'stderr', line: clipForLog(line) }, 'engine_stderr_io')
        }
        try {
          const managed = callbacks.getManaged()
          if (!managed) return
          managed.lastActivityAt = new Date()
          if (managed.stallDetectedAt) managed.stallDetectedAt = undefined
          if (managed.stallProbeAt) managed.stallProbeAt = undefined
          pushStderrEntry(line, callbacks.getTurnIndex(), callbacks.onEntry)
        } catch (entryError) {
          logger.error(
            { issueId, executionId, entryError },
            'consume_stderr_entry_processing_error',
          )
        }
      }
    }

    if (buffer.trim()) {
      if (IO_LOG_ENABLED) {
        logger.debug({ stream: 'stderr', line: clipForLog(buffer) }, 'engine_stderr_io')
      }
      const managed = callbacks.getManaged()
      if (managed) {
        pushStderrEntry(buffer, callbacks.getTurnIndex(), callbacks.onEntry)
      }
    }
  } catch (err) {
    // Stderr stream closed or errored — log for diagnostics
    logger.debug({ issueId, executionId, err }, 'consume_stderr_stream_error')
  } finally {
    reader.releaseLock()
  }
}
