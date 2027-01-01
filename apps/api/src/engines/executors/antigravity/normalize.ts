import { classifyCommand } from '@/engines/logs'
import type { NormalizedLogEntry, ToolAction } from '@/engines/types'

interface Usage {
  input_tokens?: number
  output_tokens?: number
  cache_read_tokens?: number
}

interface AntigravityEvent {
  event?: string
  conversation_id?: unknown
  init?: { cwd?: unknown, model?: unknown }
  step_update?: {
    step_index?: number
    state?: string
    step_type?: string
    text_delta?: unknown
    tool_name?: unknown
    tool_info?: { name?: unknown, parameters?: Record<string, unknown>, output?: unknown, error?: { message?: unknown } }
    usage?: Usage
  }
  result?: { status?: string, response?: unknown, error?: unknown, duration_seconds?: number, num_turns?: number, usage?: Usage }
  status?: string
  command?: { data?: { models?: unknown } }
}

export function parseJsonObject(line: string): AntigravityEvent | null {
  try {
    const value: unknown = JSON.parse(line)
    return value && typeof value === 'object' && !Array.isArray(value) ? value as AntigravityEvent : null
  } catch {
    return null
  }
}

export function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function parseTool(step: NonNullable<AntigravityEvent['step_update']>): NormalizedLogEntry[] | null {
  const toolName = text(step.tool_info?.name) ?? text(step.tool_name)
  if (!toolName) return null
  const input = step.tool_info?.parameters
  const command = text(input?.CommandLine)
  const action: ToolAction = toolName === 'run_command' && command
    ? { kind: 'command-run', command, category: classifyCommand(command) }
    : { kind: 'tool', toolName, arguments: input }
  const toolCallId = `agy-step-${step.step_index}`
  const output = step.tool_info?.output
  const error = text(step.tool_info?.error?.message)
  const entries: NormalizedLogEntry[] = [{
    entryType: 'tool-use',
    content: command ?? toolName,
    metadata: { toolCallId, toolName, input },
    toolAction: action,
    toolDetail: { kind: action.kind, toolName, toolCallId, isResult: false, raw: input },
  }]
  if (output !== undefined || error) {
    entries.push({
      entryType: error ? 'error-message' : 'tool-use',
      content: error ?? (typeof output === 'string' ? output : JSON.stringify(output)),
      metadata: { toolCallId, toolName, isResult: true },
      toolDetail: { kind: action.kind, toolName, toolCallId, isResult: true, raw: { output, error } },
    })
  }
  return entries
}

export class AntigravityLogNormalizer {
  private readonly pendingText = new Map<number, string>()
  private readonly stepUsage = new Map<number, Usage>()
  private sawAssistantText = false

  parse(line: string): NormalizedLogEntry | NormalizedLogEntry[] | null {
    const data = parseJsonObject(line)
    switch (data?.event) {
      case 'init':
        return {
          entryType: 'system-message',
          content: 'Antigravity session started',
          externalSessionId: text(data.conversation_id),
          metadata: { subtype: 'init', cwd: data.init?.cwd, model: data.init?.model },
        }
      case 'step_update':
        return data.step_update ? this.parseStep(data.step_update) : null
      case 'result':
        return data.result ? this.parseResult(data.result) : null
      default:
        return null
    }
  }

  private parseStep(step: NonNullable<AntigravityEvent['step_update']>) {
    const index = step.step_index
    if (!Number.isInteger(index) || index === undefined) return null
    if (step.state === 'ACTIVE') {
      const delta = text(step.text_delta)
      if (step.step_type === 'agent_response' && delta) {
        this.pendingText.set(index, (this.pendingText.get(index) ?? '') + delta)
      }
      return { entryType: 'system-message' as const, content: '', metadata: { subtype: 'heartbeat' } }
    }
    if (step.usage) this.stepUsage.set(index, step.usage)
    if (step.step_type === 'tool') return parseTool(step)
    if (step.step_type !== 'agent_response') return null

    const content = (this.pendingText.get(index) ?? '') + (text(step.text_delta) ?? '')
    this.pendingText.delete(index)
    if (!content.trim()) return null
    this.sawAssistantText = true
    return { entryType: 'assistant-message' as const, content }
  }

  private parseResult(result: NonNullable<AntigravityEvent['result']>): NormalizedLogEntry[] {
    const entries: NormalizedLogEntry[] = []
    const response = text(result.response)
    if (response && !this.sawAssistantText) {
      entries.push({ entryType: 'assistant-message', content: response })
    } else {
      for (const content of this.pendingText.values()) {
        if (content.trim()) entries.push({ entryType: 'assistant-message', content })
      }
    }
    this.pendingText.clear()
    this.sawAssistantText = false

    // Result usage is cumulative over the conversation; use step usage on resumed turns.
    const usage = result.num_turns === 1 && result.usage ? [result.usage] : this.stepUsage.values()
    let inputTokens = 0
    let outputTokens = 0
    let cacheReadInputTokens = 0
    for (const step of usage) {
      inputTokens += step.input_tokens ?? 0
      outputTokens += step.output_tokens ?? 0
      cacheReadInputTokens += step.cache_read_tokens ?? 0
    }
    this.stepUsage.clear()

    const isError = result.status !== 'SUCCESS'
    const error = isError ? text(result.error) ?? `Antigravity execution ended with status ${result.status ?? 'unknown'}` : undefined
    entries.push({
      entryType: isError ? 'error-message' : 'system-message',
      content: error ?? 'Antigravity turn completed',
      metadata: {
        turnCompleted: true,
        isError,
        error,
        inputTokens,
        outputTokens,
        cacheReadInputTokens,
        duration: typeof result.duration_seconds === 'number' ? result.duration_seconds * 1000 : undefined,
      },
    })
    return entries
  }
}
