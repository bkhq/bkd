import type { NormalizedLogEntry, SubagentAttribution } from '@/engines/types'
import {
  buildToolResultRaw,
  classifyToolAction,
  classifyToolKind,
  extractTextContent,
  generateToolContent,
  normalizeExecutionError,
  normalizeToolResultContent,
} from './normalizer-tool'
import type {
  ClaudeAssistant,
  ClaudeContentItem,
  ClaudeError,
  ClaudeJson,
  ClaudeRateLimit,
  ClaudeResult,
  ClaudeStreamEvent,
  ClaudeStreamEventWrapper,
  ClaudeSystem,
  ClaudeTaskUsage,
  ClaudeToolResult,
  ClaudeToolUse,
  ClaudeUser,
  ToolCallInfo,
} from './normalizer-types'

// Re-export for external consumers
export { classifyToolAction, extractTextContent } from './normalizer-tool'

/**
 * `system`/`status` carries the CLI's activity indicator as its entire payload —
 * the string that drives the spinner label in the interactive TUI. `requesting`
 * lands once per API request, so a long turn buries the chat in bare
 * `requesting` lines (57 in one turn on a real issue). `compacting` is kept:
 * it is the one value that explains a long pause.
 */
const SUPPRESSED_STATUS = new Set(['requesting', 'status'])

// ---------- Subagent attribution ----------

/**
 * Turns forwarded from a subagent carry `parent_tool_use_id` (the Agent/Task
 * tool call that dispatched them) plus the subagent identity. Everything the
 * envelope produces is tagged so the chat can nest it under that tool call
 * instead of interleaving it with the main thread.
 */
function subagentAttribution(data: ClaudeAssistant | ClaudeUser): SubagentAttribution | undefined {
  const toolCallId = data.parent_tool_use_id
  if (!toolCallId) return undefined
  return {
    toolCallId,
    ...(data.subagent_type ? { type: data.subagent_type } : {}),
    ...(data.task_description ? { description: data.task_description } : {}),
  }
}

function tagSubagent(
  result: NormalizedLogEntry | NormalizedLogEntry[] | null,
  data: ClaudeAssistant | ClaudeUser,
): NormalizedLogEntry | NormalizedLogEntry[] | null {
  const subagent = subagentAttribution(data)
  if (!subagent || !result) return result
  const tag = (entry: NormalizedLogEntry): NormalizedLogEntry => ({
    ...entry,
    metadata: { ...entry.metadata, subagent },
  })
  return Array.isArray(result) ? result.map(tag) : tag(result)
}

/** Flatten the task usage block into metadata, omitting absent counters. */
function taskUsageMetadata(usage: ClaudeTaskUsage | undefined): Record<string, number> {
  if (!usage) return {}
  return {
    ...(typeof usage.total_tokens === 'number' ? { totalTokens: usage.total_tokens } : {}),
    ...(typeof usage.tool_uses === 'number' ? { toolUses: usage.tool_uses } : {}),
    ...(typeof usage.duration_ms === 'number' ? { durationMs: usage.duration_ms } : {}),
  }
}

// ---------- Normalizer ----------

export class ClaudeLogNormalizer {
  /** Map tool_use_id → structured info for follow-up tool_result replacement. */
  private readonly toolMap = new Map<string, ToolCallInfo>()
  /** Model name extracted from first assistant message. */
  private modelName: string | undefined
  /** Last assistant message text (used to deduplicate result.result text). */
  private lastAssistantMessage: string | undefined
  private lastTotalCostUsd = 0
  private lastResultIndex = -1

  parse(rawLine: string): NormalizedLogEntry | NormalizedLogEntry[] | null {
    let data: ClaudeJson
    try {
      data = JSON.parse(rawLine)
    } catch {
      if (rawLine.trim()) {
        return { entryType: 'system-message', content: rawLine }
      }
      return null
    }

    switch (data.type) {
      case 'system':
        return this.parseSystem(data)
      case 'assistant':
        return tagSubagent(this.parseAssistant(data), data)
      case 'user':
        return tagSubagent(this.parseUser(data), data)
      case 'tool_use':
        return this.parseToolUse(data)
      case 'tool_result':
        return this.parseToolResult(data)
      case 'result':
        // The CLI numbers delivered results per run, including queued turns.
        // Drop a replay before it can count usage or close a newer turn.
        if (!data.parent_tool_use_id && typeof data.result_index === 'number') {
          if (data.result_index <= this.lastResultIndex) return null
          this.lastResultIndex = data.result_index
        }
        return this.parseResult(data)
      case 'error':
        return this.parseError(data)
      case 'stream_event':
        return this.parseStreamEventWrapper(data as ClaudeStreamEventWrapper)
      case 'content_block_delta':
      case 'content_block_start':
      case 'message_start':
      case 'message_delta':
      case 'message_stop':
      case 'content_block_stop':
        return this.parseStreamEvent(data)
      case 'rate_limit':
      case 'rate_limit_event':
        return this.parseRateLimit(data)
      // Internal lifecycle types — no user-facing value
      case 'queue-operation':
      case 'progress':
      case 'last-prompt':
        return null
      default:
        return this.parseUnknown(data as Record<string, unknown>)
    }
  }

  // ---------- System ----------

  private parseSystem(data: ClaudeSystem): NormalizedLogEntry | null {
    // A forwarded child cannot restart the main session or drain its tasks.
    if (data.parent_tool_use_id && (data.subtype === 'init'
      || data.subtype === 'session_state_changed' || data.subtype === 'background_tasks_changed')) {
      return null
    }
    switch (data.subtype) {
      case 'init':
        return {
          entryType: 'system-message',
          content: `Session started (${data.cwd ?? 'unknown dir'})`,
          timestamp: data.timestamp,
          metadata: {
            subtype: data.subtype,
            sessionId: data.session_id,
            cwd: data.cwd,
            model: data.model,
            slashCommands: Array.isArray(data.slash_commands) ? data.slash_commands : [],
            agents: Array.isArray(data.agents) ? data.agents : [],
            plugins: Array.isArray(data.plugins) ? data.plugins : [],
          },
        }
      case 'compact_boundary':
        return {
          entryType: 'system-message',
          content: 'Context compacted',
          timestamp: data.timestamp,
          metadata: {
            subtype: data.subtype,
            compactMetadata: data.compact_metadata,
          },
        }
      case 'task_started':
        // A subagent was dispatched. Carries the identity the chat needs to
        // attach the forwarded turns to their parent tool call.
        return {
          entryType: 'system-message',
          content: '',
          timestamp: data.timestamp,
          metadata: {
            subtype: data.subtype,
            taskId: data.task_id,
            toolCallId: data.tool_use_id,
            subagentType: data.subagent_type,
            description: data.description,
          },
        }
      case 'task_progress':
        return {
          entryType: 'system-message',
          content: '',
          timestamp: data.timestamp,
          metadata: {
            subtype: data.subtype,
            taskId: data.task_id,
            toolCallId: data.tool_use_id,
            subagentType: data.subagent_type,
            description: data.description,
            lastToolName: data.last_tool_name,
            ...taskUsageMetadata(data.usage),
          },
        }
      case 'task_notification':
        // Terminal status for the subagent, plus its result summary.
        return {
          entryType: 'system-message',
          content: '',
          timestamp: data.timestamp,
          metadata: {
            subtype: data.subtype,
            taskId: data.task_id,
            toolCallId: data.tool_use_id,
            status: data.status,
            summary: data.summary,
            ...taskUsageMetadata(data.usage),
          },
        }
      case 'background_tasks_changed':
        if (!Array.isArray(data.tasks)) return null
        // The authoritative live set of background tasks: the CLI re-sends the
        // full list on every change and an empty list once it drains. Carries
        // no user-facing text — settlement reads it, the chat never shows it.
        return {
          entryType: 'system-message',
          content: '',
          timestamp: data.timestamp,
          metadata: {
            subtype: data.subtype,
            backgroundTasks: data.tasks
              .filter(t => t && !t.ambient)
              .map(t => t.task_id)
              .filter((id): id is string => typeof id === 'string'),
          },
        }
      case 'stop_hook_summary':
        // Suppress — no user-facing value
        return null
      case 'session_state_changed':
        if (data.state !== 'idle' && data.state !== 'running' && data.state !== 'requires_action') return null
        return {
          entryType: 'system-message',
          content: '',
          timestamp: data.timestamp,
          metadata: {
            subtype: data.subtype,
            state: data.state,
            sessionId: data.session_id,
          },
        }
      case 'status':
        if (data.status && !SUPPRESSED_STATUS.has(data.status)) {
          return {
            entryType: 'system-message',
            content: data.status,
            timestamp: data.timestamp,
            metadata: { subtype: data.subtype },
          }
        }
        return null
      case 'hook_response':
        if (data.output) {
          return {
            entryType: 'system-message',
            content: data.output,
            timestamp: data.timestamp,
            metadata: { subtype: data.subtype, hookName: data.hook_name },
          }
        }
        return null
      default: {
        // Unknown system subtypes with no message/content are streaming
        // lifecycle/telemetry events the CLI emits during a turn
        // (thinking_tokens, task_notification, task_updated, hook_started,
        // api_retry, …). They carry no user-facing text, so the bare subtype
        // identifier must not be surfaced as a chat message.
        const msg = data.message ?? data.content ?? ''
        if (!msg) return null
        return {
          entryType: 'system-message',
          content: msg,
          timestamp: data.timestamp,
          metadata: data.subtype ? { subtype: data.subtype } : undefined,
        }
      }
    }
  }

  // ---------- Assistant ----------

  private parseAssistant(data: ClaudeAssistant): NormalizedLogEntry | NormalizedLogEntry[] | null {
    const entries: NormalizedLogEntry[] = []

    // Extract model name from first assistant message
    if (!this.modelName && data.message.model) {
      this.modelName = data.message.model
      entries.push({
        entryType: 'system-message',
        content: `System initialized with model: ${data.message.model}`,
        timestamp: data.timestamp,
      })
    }

    const contentBlocks = Array.isArray(data.message.content) ? data.message.content : null

    // Text content
    const text = extractTextContent(contentBlocks ?? data.message.content)
    if (text) {
      this.lastAssistantMessage = text
      entries.push({
        entryType: 'assistant-message',
        content: text,
        timestamp: data.timestamp,
        metadata: { messageId: data.message.id },
      })
    }

    // Image blocks: image-generating models return the image as a base64
    // `image` content block. Carry the bytes on metadata.imageData (no string
    // round-trip); the extract-images pipeline stage writes the attachment and
    // fills in the small served URL before persist/SSE.
    if (contentBlocks) {
      for (const block of contentBlocks) {
        if (block.type === 'image' && block.source?.type === 'base64' && block.source.data) {
          entries.push({
            entryType: 'assistant-message',
            content: '',
            timestamp: data.timestamp,
            metadata: {
              messageId: data.message.id,
              imageData: {
                mediaType: block.source.media_type ?? 'image/png',
                base64: block.source.data,
              },
            },
          })
        }
      }
    }

    // Thinking blocks. redacted_thinking carries only an opaque encrypted blob
    // (no readable content), so it is skipped — emitting it just produced a
    // noise "[Thinking redacted]" entry.
    if (contentBlocks) {
      for (const block of contentBlocks) {
        if (block.type === 'thinking' && block.thinking) {
          entries.push({
            entryType: 'thinking',
            content: block.thinking,
            timestamp: data.timestamp,
          })
        }
      }
    }

    // Tool use blocks (client-side and server-side)
    if (contentBlocks) {
      for (const block of contentBlocks) {
        // Client-side tool_use
        if (block.type === 'tool_use' && block.name) {
          const input = block.input ?? {}
          const toolCallId = block.id ?? ''

          if (toolCallId) {
            this.toolMap.set(toolCallId, {
              toolName: block.name,
              input,
              toolCallId,
            })
          }

          entries.push({
            entryType: 'tool-use',
            content: generateToolContent(block.name, input),
            timestamp: data.timestamp,
            metadata: {
              messageId: data.message.id,
              toolName: block.name,
              input,
              toolCallId,
            },
            toolAction: classifyToolAction(block.name, input),
            toolDetail: {
              kind: classifyToolKind(block.name),
              toolName: block.name,
              toolCallId,
              isResult: false,
              raw: input,
            },
          })
        }

        // Server-side tool_use (web_search, web_fetch, code_execution, etc.)
        if (block.type === 'server_tool_use') {
          const input = (typeof block.input === 'object' && block.input !== null ? block.input : {}) as Record<string, unknown>
          const toolCallId = block.id

          this.toolMap.set(toolCallId, {
            toolName: block.name,
            input,
            toolCallId,
          })

          entries.push({
            entryType: 'tool-use',
            content: generateToolContent(block.name, input),
            timestamp: data.timestamp,
            metadata: {
              messageId: data.message.id,
              toolName: block.name,
              input,
              toolCallId,
              serverTool: true,
            },
            toolAction: classifyToolAction(block.name, input),
            toolDetail: {
              kind: classifyToolKind(block.name),
              toolName: block.name,
              toolCallId,
              isResult: false,
              raw: input,
            },
          })
        }

        // Server tool result blocks
        if (
          block.type === 'web_search_tool_result'
          || block.type === 'web_fetch_tool_result'
          || block.type === 'code_execution_tool_result'
          || block.type === 'bash_code_execution_tool_result'
          || block.type === 'text_editor_code_execution_tool_result'
          || block.type === 'tool_search_tool_result'
        ) {
          const toolUseId = block.tool_use_id
          const info = this.toolMap.get(toolUseId)
          if (info) this.toolMap.delete(toolUseId)

          const resultContent = this.extractServerToolResultContent(block.type, block.content)
          const isError = typeof block.content === 'object'
            && block.content !== null
            && 'type' in (block.content as Record<string, unknown>)
            && String((block.content as Record<string, unknown>).type).endsWith('_error')

          entries.push({
            entryType: isError ? 'error-message' : 'tool-use',
            content: resultContent,
            timestamp: data.timestamp,
            metadata: {
              toolCallId: toolUseId,
              toolName: info?.toolName,
              isResult: true,
              serverTool: true,
            },
            toolDetail: info
              ? {
                  kind: classifyToolKind(info.toolName),
                  toolName: info.toolName,
                  toolCallId: toolUseId,
                  isResult: true,
                  raw: buildToolResultRaw(info, resultContent, isError),
                }
              : undefined,
          })
        }
      }
    }

    if (entries.length === 0) return null
    return entries
  }

  // ---------- User ----------

  private parseUser(data: ClaudeUser): NormalizedLogEntry | NormalizedLogEntry[] | null {
    // Skip replay messages (historical context from --resume)
    if (data.isReplay) return null

    const contentBlocks = Array.isArray(data.message.content) ? data.message.content : null

    // Synthetic messages (injected by CLI, e.g. hook output)
    if (data.isSynthetic && contentBlocks) {
      const entries: NormalizedLogEntry[] = []
      for (const item of contentBlocks) {
        if (item.type === 'text' && item.text) {
          entries.push({
            entryType: 'system-message',
            content: item.text,
            timestamp: data.timestamp,
          })
        }
      }
      return entries.length > 0 ? entries : null
    }

    // Tool results embedded in user messages
    const toolResults = (contentBlocks ?? []).filter(
      (block): block is Extract<ClaudeContentItem, { type: 'tool_result' }> =>
        block.type === 'tool_result',
    )

    if (toolResults.length > 0) {
      const kept: NormalizedLogEntry[] = []

      for (const tr of toolResults) {
        const toolUseId = tr.tool_use_id ?? ''

        const info = toolUseId ? this.toolMap.get(toolUseId) : undefined
        if (info && toolUseId) this.toolMap.delete(toolUseId)
        const resultContent = normalizeToolResultContent(tr.content)

        kept.push({
          entryType: tr.is_error ? 'error-message' : 'tool-use',
          content: resultContent,
          timestamp: data.timestamp,
          metadata: {
            toolCallId: toolUseId,
            toolName: info?.toolName,
            isResult: true,
          },
          toolDetail: info ?
              {
                kind: classifyToolKind(info.toolName),
                toolName: info.toolName,
                toolCallId: toolUseId,
                isResult: true,
                raw: buildToolResultRaw(info, resultContent, tr.is_error),
              } :
            undefined,
        })
      }

      if (kept.length === 0) return null
      return kept
    }

    // Slash command output — only treat content wrapped in <local-command-stdout>
    const rawContent = typeof data.message.content === 'string' ? data.message.content : null
    if (rawContent) {
      if (rawContent.includes('<local-command-stdout>')) {
        const stripped = rawContent
          .replace(/^<local-command-stdout>\s*/, '')
          .replace(/\s*<\/local-command-stdout>\s*$/, '')
          .trim()
        if (stripped) {
          return {
            entryType: 'system-message',
            content: stripped,
            timestamp: data.timestamp,
            metadata: { subtype: 'command_output' },
          }
        }
      }
      // Non-command user message echoes → discard
      return null
    }

    return null
  }

  // ---------- Standalone tool_use / tool_result ----------

  private parseToolUse(data: ClaudeToolUse): NormalizedLogEntry | null {
    if (!data.name) return null

    const input = data.input ?? {}
    const toolCallId = data.id ?? ''

    if (toolCallId) {
      this.toolMap.set(toolCallId, { toolName: data.name, input, toolCallId })
    }

    return {
      entryType: 'tool-use',
      content: generateToolContent(data.name, input),
      timestamp: data.timestamp,
      metadata: { toolName: data.name, input, toolCallId },
      toolAction: classifyToolAction(data.name, input),
      toolDetail: {
        kind: classifyToolKind(data.name),
        toolName: data.name,
        toolCallId,
        isResult: false,
        raw: input,
      },
    }
  }

  private parseToolResult(data: ClaudeToolResult): NormalizedLogEntry | null {
    const toolUseId = data.tool_use_id ?? ''

    const info = toolUseId ? this.toolMap.get(toolUseId) : undefined
    if (info && toolUseId) this.toolMap.delete(toolUseId)
    const resultContent = normalizeToolResultContent(data.content)

    return {
      entryType: data.is_error ? 'error-message' : 'tool-use',
      content: resultContent,
      timestamp: data.timestamp,
      metadata: {
        toolCallId: toolUseId,
        toolName: info?.toolName,
        isResult: true,
      },
      toolDetail: info ?
          {
            kind: classifyToolKind(info.toolName),
            toolName: info.toolName,
            toolCallId: toolUseId,
            isResult: true,
            raw: buildToolResultRaw(info, resultContent, data.is_error),
          } :
        undefined,
    }
  }

  // ---------- Streaming events ----------

  /** Unwrap `{"type":"stream_event","event":{...}}` wrapper and delegate. */
  private parseStreamEventWrapper(data: ClaudeStreamEventWrapper): NormalizedLogEntry | null {
    if (!data.event) return null
    // Merge outer fields (session_id, parent_tool_use_id, uuid, timestamp)
    // into the inner event so downstream parsers see them.
    const inner: ClaudeStreamEvent = {
      ...data.event,
      session_id: data.event.session_id ?? data.session_id,
      parent_tool_use_id: data.event.parent_tool_use_id ?? data.parent_tool_use_id ?? undefined,
      uuid: data.event.uuid ?? data.uuid,
      timestamp: data.event.timestamp ?? data.timestamp,
    }
    return this.parseStreamEvent(inner)
  }

  private parseStreamEvent(data: ClaudeStreamEvent): NormalizedLogEntry | null {
    switch (data.type) {
      case 'content_block_delta':
        return this.parseContentBlockDelta(data)
      case 'message_start':
        return this.parseMessageStart(data)
      case 'message_delta':
        return this.parseMessageDelta(data)
      // content_block_start, content_block_stop, message_stop — no user-facing output
      default:
        return null
    }
  }

  private parseContentBlockDelta(_data: ClaudeStreamEvent): NormalizedLogEntry | null {
    // Ignore streaming deltas — complete assistant messages contain the full content.
    return null
  }

  private parseMessageStart(data: ClaudeStreamEvent): NormalizedLogEntry | null {
    if (data.message?.model && !this.modelName) {
      this.modelName = data.message.model
      return {
        entryType: 'system-message',
        content: `System initialized with model: ${data.message.model}`,
        timestamp: data.timestamp,
      }
    }
    return null
  }

  private parseMessageDelta(data: ClaudeStreamEvent): NormalizedLogEntry | null {
    // Emit token usage from message_delta if not from subagent
    if (!data.parent_tool_use_id && data.usage) {
      const input =
        (data.usage.input_tokens ?? 0)
        + (data.usage.cache_creation_input_tokens ?? 0)
        + (data.usage.cache_read_input_tokens ?? 0)
      const output = data.usage.output_tokens ?? 0
      if (input > 0 || output > 0) {
        const metadata: Record<string, unknown> = {
          inputTokens: input,
          outputTokens: output,
        }
        // Include enriched usage fields when present
        if (data.usage.service_tier) metadata.serviceTier = data.usage.service_tier
        if (data.usage.inference_geo) metadata.inferenceGeo = data.usage.inference_geo
        if (data.usage.server_tool_use) metadata.serverToolUse = data.usage.server_tool_use
        if (data.usage.cache_creation) metadata.cacheCreation = data.usage.cache_creation

        return {
          entryType: 'token-usage',
          content: `${input} input · ${output} output`,
          timestamp: data.timestamp,
          metadata,
        }
      }
    }
    return null
  }

  /** Extract human-readable content from server tool result blocks. */
  private extractServerToolResultContent(blockType: string, content: unknown): string {
    if (!content || typeof content !== 'object') return `${blockType}: (empty)`

    // Error result (all server tool errors share *_error type suffix)
    const contentObj = content as Record<string, unknown>
    if (typeof contentObj.type === 'string' && contentObj.type.endsWith('_error')) {
      return `Error: ${contentObj.error_code ?? contentObj.type}${contentObj.error_message ? ` — ${contentObj.error_message}` : ''}`
    }

    switch (blockType) {
      case 'web_search_tool_result':
        // Array of WebSearchResultBlock
        if (Array.isArray(content)) {
          return content
            .map((r: Record<string, unknown>) => r.title ?? r.url ?? '')
            .filter(Boolean)
            .join(', ') || 'Web search completed'
        }
        return 'Web search completed'

      case 'web_fetch_tool_result': {
        // WebFetchBlock — extract text from nested structure
        if ('page_content' in contentObj && typeof contentObj.page_content === 'string') {
          return contentObj.page_content.slice(0, 500)
        }
        if ('content' in contentObj) {
          const inner = contentObj.content
          if (typeof inner === 'string') return inner.slice(0, 500)
          if (typeof inner === 'object' && inner !== null) {
            const innerObj = inner as Record<string, unknown>
            // { type: 'web_fetch_result', content: "..." } or { page_content: "..." }
            if (typeof innerObj.page_content === 'string') return innerObj.page_content.slice(0, 500)
            if (typeof innerObj.content === 'string') return innerObj.content.slice(0, 500)
            return JSON.stringify(inner).slice(0, 500)
          }
        }
        return 'Web fetch completed'
      }

      case 'code_execution_tool_result':
      case 'bash_code_execution_tool_result': {
        // CodeExecutionResultBlock with stdout/stderr
        const stdout = contentObj.stdout ?? ''
        const stderr = contentObj.stderr ?? ''
        const rc = contentObj.return_code
        const parts: string[] = []
        if (stdout) parts.push(String(stdout).slice(0, 500))
        if (stderr) parts.push(`stderr: ${String(stderr).slice(0, 200)}`)
        if (rc !== undefined && rc !== 0) parts.push(`exit: ${rc}`)
        return parts.join('\n') || 'Code execution completed'
      }

      case 'text_editor_code_execution_tool_result':
        return 'Text editor operation completed'

      case 'tool_search_tool_result':
        return 'Tool search completed'

      default:
        return JSON.stringify(content).slice(0, 300)
    }
  }

  // ---------- Result ----------

  private parseResult(data: ClaudeResult): NormalizedLogEntry | NormalizedLogEntry[] {
    const entries: NormalizedLogEntry[] = []
    const isLogicalError = !!data.is_error || data.subtype !== 'success'

    // Modern CLI nests tokens under `usage` and reports `total_cost_usd`;
    // legacy top-level fields take precedence when present.
    // Input counts cache tokens, same convention as parseMessageDelta.
    const usage = data.usage
    const usageInput = usage
      ? (usage.input_tokens ?? 0)
      + (usage.cache_creation_input_tokens ?? 0)
      + (usage.cache_read_input_tokens ?? 0)
      : undefined
    const inputTokens = data.input_tokens ?? usageInput
    const outputTokens = data.output_tokens ?? usage?.output_tokens
    const costUsd = data.cost_usd ?? this.takeCostDelta(data.total_cost_usd)

    // The CLI closes a task notification with a result that ran no turn.
    const isEmptyNotification = data.num_turns === 0 && data.origin?.kind === 'task-notification'

    const parts: string[] = []
    if (!isEmptyNotification) {
      if (data.duration_ms) parts.push(`${(data.duration_ms / 1000).toFixed(1)}s`)
      if (inputTokens) parts.push(`${inputTokens} input`)
      if (outputTokens) parts.push(`${outputTokens} output`)
      if (costUsd) parts.push(`$${costUsd.toFixed(4)}`)
    }

    let errorSummary: string | undefined
    let errorKind: string | undefined
    if (Array.isArray(data.errors) && data.errors.length > 0) {
      const first = data.errors[0]
      const rawError = typeof first === 'string' ? first : JSON.stringify(first)
      const normalized = normalizeExecutionError(rawError)
      errorSummary = normalized.summary
      errorKind = normalized.kind
    }

    if (isLogicalError) {
      parts.unshift(`Execution ${data.subtype ?? 'error'}`)
      if (errorSummary) parts.push(errorSummary)
    }

    entries.push({
      entryType: isLogicalError ? 'error-message' : 'system-message',
      content: parts.length ? parts.join(' · ') : '',
      timestamp: data.timestamp,
      metadata: {
        source: 'result',
        turnCompleted: true,
        ...(data.parent_tool_use_id && { subagent: { toolCallId: data.parent_tool_use_id } }),
        ...(isEmptyNotification && { notificationOnly: true }),
        ...(data.queued_turn_count != null && { queuedTurnCount: data.queued_turn_count }),
        resultSubtype: data.subtype,
        isError: isLogicalError,
        errorKind,
        error: errorSummary,
        sessionId: data.session_id,
        costUsd,
        inputTokens,
        outputTokens,
        ...(usage?.cache_read_input_tokens != null &&
          { cacheReadInputTokens: usage.cache_read_input_tokens }),
        ...(usage?.cache_creation_input_tokens != null &&
          { cacheCreationInputTokens: usage.cache_creation_input_tokens }),
        duration: data.duration_ms,
        numTurns: data.num_turns,
        modelUsage: data.modelUsage ?? data.model_usage,
      },
    })

    // If result contains text that wasn't already emitted as assistant message,
    // emit it (same logic as vibe-kanban reference)
    if (
      data.subtype === 'success' &&
      typeof data.result === 'string' &&
      data.result.trim() &&
      (!this.lastAssistantMessage || !this.lastAssistantMessage.includes(data.result))
    ) {
      entries.push({
        entryType: 'assistant-message',
        content: data.result,
        timestamp: data.timestamp,
        metadata: { source: 'result' },
      })
    }

    return entries
  }

  /** `total_cost_usd` is cumulative for the process; return this result's share. */
  private takeCostDelta(total: number | undefined): number | undefined {
    if (total === undefined) return undefined
    const delta = total >= this.lastTotalCostUsd ? total - this.lastTotalCostUsd : total
    this.lastTotalCostUsd = total
    return delta
  }

  // ---------- Error ----------

  private parseError(data: ClaudeError): NormalizedLogEntry {
    return {
      entryType: 'error-message',
      content: data.error?.message ?? data.message ?? 'Unknown error',
      timestamp: data.timestamp,
      metadata: { errorType: data.error?.type },
    }
  }

  // ---------- Rate limit ----------

  private parseRateLimit(data: ClaudeRateLimit): NormalizedLogEntry | null {
    // `rate_limit_event` is also sent on healthy calls; only a rejection is worth a line.
    const status = data.rate_limit_info?.status
    if (status !== undefined && status !== 'rejected') return null
    return {
      entryType: 'system-message',
      content: 'Rate limit reached',
      timestamp: data.timestamp,
      metadata: {
        subtype: 'rate_limit',
        rateLimitInfo: data.rate_limit_info,
      },
    }
  }

  // ---------- Unknown ----------

  private parseUnknown(data: Record<string, unknown>): NormalizedLogEntry | null {
    const fallbackContent = (data.message ?? data.content ?? '') as string
    const fallbackStr =
      typeof fallbackContent === 'string' ? fallbackContent : JSON.stringify(fallbackContent)
    if (!fallbackStr.trim()) return null
    return {
      entryType: 'system-message',
      content: fallbackStr,
      timestamp: data.timestamp as string | undefined,
      metadata: { subtype: (data.type as string) ?? 'unknown' },
    }
  }
}
