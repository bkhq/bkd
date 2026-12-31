import type { NormalizedLogEntry } from '@/engines/types'

// ---------- Pure classification functions ----------

export function isTurnCompletionEntry(entry: NormalizedLogEntry): boolean {
  // Keep the usage on these results without ending the main turn.
  if (entry.metadata?.subagent || entry.metadata?.notificationOnly) return false
  if (entry.metadata?.turnCompleted === true) return true
  if (entry.metadata && Object.hasOwn(entry.metadata, 'resultSubtype')) {
    return true
  }
  return false
}

export function isCancelledNoiseEntry(entry: NormalizedLogEntry): boolean {
  const subtype = entry.metadata?.resultSubtype
  if (typeof subtype !== 'string' || subtype !== 'error_during_execution') return false
  const raw = `${entry.content ?? ''} ${String(entry.metadata?.error ?? '')}`.toLowerCase()
  return (
    raw.includes('request was aborted') ||
    raw.includes('request interrupted by user') ||
    raw.includes('rust analyzer lsp crashed') ||
    raw.includes('rust-analyzer-lsp')
  )
}

/**
 * The live background task set, mirrored from the CLI's
 * `background_tasks_changed` event. `[]` means the last task drained;
 * `undefined` means this entry says nothing about background tasks.
 */
export function readBackgroundTaskIds(entry: NormalizedLogEntry): string[] | undefined {
  if (entry.metadata?.subtype !== 'background_tasks_changed') return undefined
  const ids = entry.metadata.backgroundTasks
  return Array.isArray(ids) ? (ids as string[]) : []
}

// Automatic starts have no BKD user message to dispatch START_TURN.
export function isTurnRestartEntry(entry: NormalizedLogEntry): boolean {
  if (entry.entryType !== 'system-message' || entry.metadata?.subagent) return false
  const subtype = entry.metadata?.subtype
  return subtype === 'init' || subtype === 'turn_started' || subtype === 'thread_active'
}
