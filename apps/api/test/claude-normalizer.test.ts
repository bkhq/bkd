import { describe, expect, test } from 'bun:test'
import { ClaudeLogNormalizer } from '@/engines/executors/claude'
import { generateToolContent } from '@/engines/executors/claude/normalizer-tool'
import type { NormalizedLogEntry } from '@/engines/types'

function line(obj: Record<string, unknown>): string {
  return JSON.stringify(obj)
}

// Helper to flatten parse result into array
function parseAll(normalizer: ClaudeLogNormalizer, rawLine: string): NormalizedLogEntry[] {
  const result = normalizer.parse(rawLine)
  if (!result) return []
  return Array.isArray(result) ? result : [result]
}

describe('ClaudeLogNormalizer', () => {
  describe('no rules — output matches original normalizeLog', () => {
    const normalizer = new ClaudeLogNormalizer()

    test('assistant text message', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'assistant',
          timestamp: '2025-01-01T00:00:00Z',
          message: {
            id: 'msg1',
            content: [{ type: 'text', text: 'Hello world' }],
          },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('assistant-message')
      expect(entries[0]!.content).toBe('Hello world')
    })

    test('assistant with tool_use', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'assistant',
          timestamp: '2025-01-01T00:00:00Z',
          message: {
            id: 'msg2',
            content: [
              { type: 'text', text: 'Let me read' },
              {
                type: 'tool_use',
                id: 'tu_1',
                name: 'Read',
                input: { file_path: '/foo' },
              },
            ],
          },
        }),
      )
      expect(entries).toHaveLength(2)
      expect(entries[0]!.entryType).toBe('assistant-message')
      expect(entries[1]!.entryType).toBe('tool-use')
      // Content now shows the path instead of generic "Tool: Read"
      expect(entries[1]!.content).toBe('/foo')
      expect(entries[1]!.toolDetail?.toolName).toBe('Read')
      expect(entries[1]!.toolDetail?.kind).toBe('file-read')
      expect(entries[1]!.toolDetail?.isResult).toBe(false)
    })

    test('assistant image block → assistant-message carrying metadata.imageData', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'assistant',
          timestamp: '2025-01-01T00:00:00Z',
          message: {
            id: 'msg_img',
            content: [
              {
                type: 'image',
                source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' },
              },
            ],
          },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('assistant-message')
      expect(entries[0]!.content).toBe('')
      expect(entries[0]!.metadata?.imageData).toEqual({ mediaType: 'image/jpeg', base64: 'QUJD' })
    })

    test('standalone tool_use', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'tool_use',
          name: 'Bash',
          id: 'tu_2',
          input: { command: 'ls' },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('tool-use')
      expect(entries[0]!.toolAction?.kind).toBe('command-run')
      expect(entries[0]!.content).toBe('ls')
    })

    test('tool_result', () => {
      const entries = parseAll(
        normalizer,
        line({ type: 'tool_result', tool_use_id: 'tu_2', content: 'file.txt' }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('tool-use')
      expect(entries[0]!.metadata?.isResult).toBe(true)
    })

    test('tool_result correlates with tool_use via toolMap', () => {
      const n = new ClaudeLogNormalizer()
      // First emit tool_use
      n.parse(
        line({
          type: 'tool_use',
          name: 'Bash',
          id: 'tu_corr',
          input: { command: 'echo hi' },
        }),
      )
      // Then emit tool_result
      const entries = parseAll(
        n,
        line({
          type: 'tool_result',
          tool_use_id: 'tu_corr',
          content: 'hi',
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.metadata?.toolName).toBe('Bash')
      expect(entries[0]!.toolDetail?.toolName).toBe('Bash')
      expect(entries[0]!.toolDetail?.isResult).toBe(true)
    })

    test('error message', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'error',
          error: { type: 'api_error', message: 'Rate limit' },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('error-message')
      expect(entries[0]!.content).toBe('Rate limit')
    })

    test('system init', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'system',
          subtype: 'init',
          session_id: 's1',
          cwd: '/home',
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('system-message')
      expect(entries[0]!.content).toContain('/home')
    })

    test('result with metrics', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'result',
          subtype: 'success',
          duration_ms: 5000,
          input_tokens: 100,
          output_tokens: 50,
          cost_usd: 0.01,
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('system-message')
      expect(entries[0]!.content).toContain('5.0s')
      expect(entries[0]!.metadata?.turnCompleted).toBe(true)
      expect(entries[0]!.metadata?.inputTokens).toBe(100)
      expect(entries[0]!.metadata?.outputTokens).toBe(50)
      expect(entries[0]!.metadata?.costUsd).toBe(0.01)
    })

    test('result with modern wire format (nested usage + total_cost_usd)', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'result',
          subtype: 'success',
          duration_ms: 19583,
          num_turns: 1,
          session_id: 's1',
          total_cost_usd: 0.0523,
          usage: {
            input_tokens: 10,
            cache_creation_input_tokens: 200,
            cache_read_input_tokens: 3000,
            output_tokens: 450,
          },
          modelUsage: {
            'claude-opus-4-8': {
              inputTokens: 10,
              outputTokens: 450,
              costUSD: 0.0523,
              contextWindow: 200000,
            },
          },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.metadata?.turnCompleted).toBe(true)
      // input = input + cache_creation + cache_read (same convention as message_delta)
      expect(entries[0]!.metadata?.inputTokens).toBe(3210)
      expect(entries[0]!.metadata?.outputTokens).toBe(450)
      expect(entries[0]!.metadata?.costUsd).toBe(0.0523)
      expect(entries[0]!.metadata?.cacheReadInputTokens).toBe(3000)
      expect(entries[0]!.metadata?.cacheCreationInputTokens).toBe(200)
      expect(entries[0]!.content).toContain('3210 input')
      expect(entries[0]!.content).toContain('$0.0523')
    })

    test('thinking blocks produce thinking entries', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'assistant',
          message: { content: [{ type: 'thinking', thinking: 'hmm' }] },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('thinking')
      expect(entries[0]!.content).toBe('hmm')
    })

    test('result with deduplicated assistant text', () => {
      const n = new ClaudeLogNormalizer()
      // First emit an assistant message
      n.parse(
        line({
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Done!' }] },
        }),
      )
      // Then result with same text — should NOT produce assistant-message
      const entries = parseAll(
        n,
        line({
          type: 'result',
          subtype: 'success',
          result: 'Done!',
        }),
      )
      // Only the result system-message entry
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('system-message')
    })

    test('result with new assistant text', () => {
      const n = new ClaudeLogNormalizer()
      // Result with text that was NOT emitted as assistant message
      const entries = parseAll(
        n,
        line({
          type: 'result',
          subtype: 'success',
          result: 'Final answer',
          duration_ms: 1000,
        }),
      )
      expect(entries).toHaveLength(2)
      expect(entries[0]!.entryType).toBe('system-message')
      expect(entries[1]!.entryType).toBe('assistant-message')
      expect(entries[1]!.content).toBe('Final answer')
    })
  })

  describe('streaming events', () => {
    const normalizer = new ClaudeLogNormalizer()

    test('content_block_delta text is ignored (complete assistant message used instead)', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: 'Hi' },
        }),
      )
      expect(entries).toHaveLength(0)
    })

    test('content_block_delta thinking is ignored (complete assistant message used instead)', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'content_block_delta',
          delta: { type: 'thinking_delta', thinking: 'pondering...' },
        }),
      )
      expect(entries).toHaveLength(0)
    })

    test('message_start with model emits system init', () => {
      const n = new ClaudeLogNormalizer()
      const entries = parseAll(
        n,
        line({
          type: 'message_start',
          message: { model: 'claude-opus-4-6', role: 'assistant' },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('system-message')
      expect(entries[0]!.content).toContain('claude-opus-4-6')
    })

    test('message_delta with usage emits token-usage', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'message_delta',
          usage: { input_tokens: 500, output_tokens: 200 },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('token-usage')
      expect(entries[0]!.content).toContain('500')
    })

    test('message_delta from subagent is suppressed', () => {
      const result = normalizer.parse(
        line({
          type: 'message_delta',
          parent_tool_use_id: 'tu_sub1',
          usage: { input_tokens: 500, output_tokens: 200 },
        }),
      )
      expect(result).toBeNull()
    })
  })

  describe('rate limit events', () => {
    test('rate_limit event produces system-message', () => {
      const normalizer = new ClaudeLogNormalizer()
      const entries = parseAll(
        normalizer,
        line({ type: 'rate_limit', rate_limit_info: { retryAfter: 30 } }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('system-message')
      expect(entries[0]!.content).toBe('Rate limit reached')
    })

    test('rate_limit_event with status allowed is suppressed', () => {
      const normalizer = new ClaudeLogNormalizer()
      const entries = parseAll(
        normalizer,
        line({
          type: 'rate_limit_event',
          rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' },
        }),
      )
      expect(entries).toHaveLength(0)
    })

    test('rate_limit_event with status rejected produces system-message', () => {
      const normalizer = new ClaudeLogNormalizer()
      const entries = parseAll(
        normalizer,
        line({
          type: 'rate_limit_event',
          rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.content).toBe('Rate limit reached')
      expect(entries[0]!.metadata?.rateLimitInfo).toEqual({
        status: 'rejected',
        rateLimitType: 'five_hour',
      })
    })
  })

  describe('multiple results in one process', () => {
    const result = (extra: Record<string, unknown>) =>
      line({ type: 'result', subtype: 'success', session_id: 's1', ...extra })

    test('costUsd is the delta of the cumulative total_cost_usd', () => {
      const normalizer = new ClaudeLogNormalizer()
      const first = parseAll(
        normalizer,
        result({ result_index: 0, origin: null, num_turns: 4, duration_ms: 7067, total_cost_usd: 0.01 }),
      )
      const second = parseAll(
        normalizer,
        result({
          result_index: 1,
          origin: { kind: 'peer' },
          num_turns: 1,
          duration_ms: 1790,
          total_cost_usd: 0.0105,
        }),
      )
      expect(first[0]!.metadata?.costUsd).toBeCloseTo(0.01, 10)
      expect(first[0]!.content).toContain('$0.0100')
      expect(second[0]!.metadata?.costUsd).toBeCloseTo(0.0005, 10)
      expect(second[0]!.content).toContain('$0.0005')
    })

    test('a lower total starts a new baseline', () => {
      const normalizer = new ClaudeLogNormalizer()
      parseAll(normalizer, result({ num_turns: 1, total_cost_usd: 0.05 }))
      const next = parseAll(normalizer, result({ num_turns: 1, total_cost_usd: 0.02 }))
      expect(next[0]!.metadata?.costUsd).toBe(0.02)
    })

    test('empty task-notification results retain accounting without ending main work', () => {
      const normalizer = new ClaudeLogNormalizer()
      parseAll(normalizer, result({ num_turns: 1, duration_ms: 1790, total_cost_usd: 0.0105 }))
      const entries = parseAll(
        normalizer,
        result({
          result_index: 2,
          origin: { kind: 'task-notification', producer: 'session-task' },
          num_turns: 0,
          duration_ms: 3,
          total_cost_usd: 0.0105,
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.content).toBe('')
      expect(entries[0]!.metadata?.turnCompleted).toBe(true)
      expect(entries[0]!.metadata?.notificationOnly).toBe(true)
      expect(entries[0]!.metadata?.costUsd).toBe(0)
    })
  })

  describe('replay and synthetic messages', () => {
    const normalizer = new ClaudeLogNormalizer()

    test('replay user messages are skipped', () => {
      const result = normalizer.parse(
        line({
          type: 'user',
          isReplay: true,
          message: { content: 'old message' },
        }),
      )
      expect(result).toBeNull()
    })

    test('synthetic user messages produce system-message', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'user',
          isSynthetic: true,
          message: {
            content: [{ type: 'text', text: 'injected by hook' }],
          },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('system-message')
      expect(entries[0]!.content).toBe('injected by hook')
    })
  })

  describe('Read/Glob/Grep tool_use entries are preserved (no filtering)', () => {
    const normalizer = new ClaudeLogNormalizer()

    test('standalone Read tool_use is preserved', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'tool_use',
          name: 'Read',
          id: 'tu_read1',
          input: { file_path: '/bar' },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('tool-use')
      expect(entries[0]!.toolDetail?.toolName).toBe('Read')
    })

    test('standalone Bash tool_use is preserved', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'tool_use',
          name: 'Bash',
          id: 'tu_bash1',
          input: { command: 'echo hi' },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.content).toBe('echo hi')
    })
  })

  describe('assistant mixed message preserves all tool_use entries', () => {
    const normalizer = new ClaudeLogNormalizer()

    test('text + Read tool_use both preserved', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'assistant',
          message: {
            id: 'msg3',
            content: [
              { type: 'text', text: 'Let me check' },
              {
                type: 'tool_use',
                id: 'tu_r1',
                name: 'Read',
                input: { file_path: '/x' },
              },
            ],
          },
        }),
      )
      expect(entries).toHaveLength(2)
      expect(entries[0]!.entryType).toBe('assistant-message')
      expect(entries[0]!.content).toBe('Let me check')
      expect(entries[1]!.entryType).toBe('tool-use')
      expect(entries[1]!.toolDetail?.toolName).toBe('Read')
    })

    test('Read-only assistant message produces tool-use entry', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'assistant',
          message: {
            id: 'msg4',
            content: [
              {
                type: 'tool_use',
                id: 'tu_r2',
                name: 'Read',
                input: { file_path: '/y' },
              },
            ],
          },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('tool-use')
      expect(entries[0]!.toolDetail?.toolName).toBe('Read')
    })

    test('mixed Read + Edit: both preserved', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'assistant',
          message: {
            id: 'msg5',
            content: [
              {
                type: 'tool_use',
                id: 'tu_r3',
                name: 'Read',
                input: { file_path: '/a' },
              },
              {
                type: 'tool_use',
                id: 'tu_e1',
                name: 'Edit',
                input: { file_path: '/b' },
              },
            ],
          },
        }),
      )
      expect(entries).toHaveLength(2)
      expect(entries[0]!.toolDetail?.toolName).toBe('Read')
      expect(entries[1]!.toolDetail?.toolName).toBe('Edit')
      expect(entries[1]!.content).toBe('/b')
    })
  })

  describe('tool_result correlation — all results preserved', () => {
    test('tool_result for Read is preserved', () => {
      const normalizer = new ClaudeLogNormalizer()

      // Parse the tool_use first (registers in toolMap)
      normalizer.parse(
        line({
          type: 'tool_use',
          name: 'Read',
          id: 'tu_corr1',
          input: { file_path: '/z' },
        }),
      )

      // tool_result is now also preserved
      const entries = parseAll(
        normalizer,
        line({
          type: 'tool_result',
          tool_use_id: 'tu_corr1',
          content: 'file contents',
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.content).toBe('file contents')
      expect(entries[0]!.metadata?.toolName).toBe('Read')
    })

    test('tool_result for Bash is preserved', () => {
      const normalizer = new ClaudeLogNormalizer()

      normalizer.parse(
        line({
          type: 'tool_use',
          name: 'Bash',
          id: 'tu_corr2',
          input: { command: 'ls' },
        }),
      )

      const entries = parseAll(
        normalizer,
        line({
          type: 'tool_result',
          tool_use_id: 'tu_corr2',
          content: 'output',
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.content).toBe('output')
    })

    test('user message with tool_result blocks — all preserved', () => {
      const normalizer = new ClaudeLogNormalizer()

      // Parse assistant message with Read + Edit tool_use
      normalizer.parse(
        line({
          type: 'assistant',
          message: {
            id: 'msg6',
            content: [
              {
                type: 'tool_use',
                id: 'tu_uc1',
                name: 'Read',
                input: { file_path: '/f' },
              },
              {
                type: 'tool_use',
                id: 'tu_uc2',
                name: 'Edit',
                input: { file_path: '/g' },
              },
            ],
          },
        }),
      )

      // User message with two tool_results — both preserved
      const entries = parseAll(
        normalizer,
        line({
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'tu_uc1',
                content: 'read result',
              },
              {
                type: 'tool_result',
                tool_use_id: 'tu_uc2',
                content: 'edit result',
              },
            ],
          },
        }),
      )
      expect(entries).toHaveLength(2)
      expect(entries[0]!.content).toBe('read result')
      expect(entries[1]!.content).toBe('edit result')
    })

    test('user message with Read + Glob tool_results — all preserved', () => {
      const normalizer = new ClaudeLogNormalizer()

      normalizer.parse(
        line({
          type: 'assistant',
          message: {
            id: 'msg7',
            content: [
              { type: 'tool_use', id: 'tu_all1', name: 'Read', input: {} },
              { type: 'tool_use', id: 'tu_all2', name: 'Glob', input: {} },
            ],
          },
        }),
      )

      const entries = parseAll(
        normalizer,
        line({
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'tu_all1', content: 'a' },
              { type: 'tool_result', tool_use_id: 'tu_all2', content: 'b' },
            ],
          },
        }),
      )
      expect(entries).toHaveLength(2)
      expect(entries[0]!.content).toBe('a')
      expect(entries[1]!.content).toBe('b')
    })
  })

  describe('tools pass through with concise content', () => {
    const normalizer = new ClaudeLogNormalizer()

    test('Edit shows file path', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'tool_use',
          name: 'Edit',
          id: 'tu_edit',
          input: { file_path: '/x' },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.content).toBe('/x')
    })

    test('Bash shows command', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'tool_use',
          name: 'Bash',
          id: 'tu_bash',
          input: { command: 'echo' },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.content).toBe('echo')
    })

    test('Write shows file path', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'tool_use',
          name: 'Write',
          id: 'tu_write',
          input: { file_path: '/w' },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.content).toBe('/w')
    })
  })

  describe('concise content generation', () => {
    const normalizer = new ClaudeLogNormalizer()

    test('Grep shows pattern', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'tool_use',
          name: 'Grep',
          id: 'tu_grep',
          input: { pattern: 'TODO', path: 'src/' },
        }),
      )
      expect(entries[0]!.content).toBe('TODO in src/')
    })

    test('Glob shows pattern', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'tool_use',
          name: 'Glob',
          id: 'tu_glob',
          input: { pattern: '**/*.ts' },
        }),
      )
      expect(entries[0]!.content).toBe('**/*.ts')
    })

    test('WebFetch shows URL', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'tool_use',
          name: 'WebFetch',
          id: 'tu_wf',
          input: { url: 'https://example.com' },
        }),
      )
      expect(entries[0]!.content).toBe('https://example.com')
    })

    test('MCP tool shows formatted name', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'tool_use',
          name: 'mcp__server__tool_name',
          id: 'tu_mcp',
          input: {},
        }),
      )
      expect(entries[0]!.content).toBe('mcp:server:tool_name')
    })

    test('Task shows description', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'tool_use',
          name: 'Task',
          id: 'tu_task',
          input: { description: 'research something' },
        }),
      )
      expect(entries[0]!.content).toBe('Task: research something')
    })
  })

  describe('JSON parse failure returns system-message', () => {
    const normalizer = new ClaudeLogNormalizer()

    test('invalid JSON returns system-message with raw content', () => {
      const entries = parseAll(normalizer, 'this is not json')
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('system-message')
      expect(entries[0]!.content).toBe('this is not json')
    })

    test('empty/whitespace returns null', () => {
      expect(normalizer.parse('')).toBeNull()
      expect(normalizer.parse('   ')).toBeNull()
    })
  })

  describe('content_block_delta', () => {
    const normalizer = new ClaudeLogNormalizer()

    test('text_delta is ignored (complete assistant message used instead)', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: 'Hi' },
        }),
      )
      expect(entries).toHaveLength(0)
    })

    test('thinking_delta is ignored (complete assistant message used instead)', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'content_block_delta',
          delta: { type: 'thinking_delta', thinking: 'deep thought' },
        }),
      )
      expect(entries).toHaveLength(0)
    })
  })

  describe('user slash command output', () => {
    const normalizer = new ClaudeLogNormalizer()

    test('extracts content from local-command-stdout wrapper', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'user',
          message: {
            content: '<local-command-stdout>cost info</local-command-stdout>',
          },
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('system-message')
      expect(entries[0]!.content).toBe('cost info')
    })
  })

  describe('toolMap cleanup after tool_result', () => {
    test('toolMap entry is removed after matching tool_result', () => {
      const normalizer = new ClaudeLogNormalizer()

      // Parse tool_use (registers in toolMap)
      normalizer.parse(line({ type: 'tool_use', name: 'Read', id: 'tu_clean1', input: {} }))

      // First result consumes the toolMap entry
      const first = parseAll(
        normalizer,
        line({
          type: 'tool_result',
          tool_use_id: 'tu_clean1',
          content: 'data',
        }),
      )
      expect(first).toHaveLength(1)
      expect(first[0]!.metadata?.toolName).toBe('Read')

      // Second result with same id — no toolMap entry, so toolName is undefined
      const second = parseAll(
        normalizer,
        line({
          type: 'tool_result',
          tool_use_id: 'tu_clean1',
          content: 'duplicate',
        }),
      )
      expect(second).toHaveLength(1)
      expect(second[0]!.content).toBe('duplicate')
      expect(second[0]!.metadata?.toolName).toBeUndefined()
    })
  })

  describe('system subtypes', () => {
    const normalizer = new ClaudeLogNormalizer()

    test('compact_boundary', () => {
      const entries = parseAll(normalizer, line({ type: 'system', subtype: 'compact_boundary' }))
      expect(entries).toHaveLength(1)
      expect(entries[0]!.content).toBe('Context compacted')
    })

    // task_started / task_progress / task_notification now carry subagent
    // attribution — see claude-subagent.test.ts.
    test('streaming telemetry subtypes with no content are suppressed', () => {
      for (const subtype of ['thinking_tokens', 'task_updated', 'hook_started', 'api_retry']) {
        const result = normalizer.parse(line({ type: 'system', subtype }))
        expect(result).toBeNull()
      }
    })

    test('unknown system subtype still surfaces when it carries content', () => {
      const entries = parseAll(
        normalizer,
        line({ type: 'system', subtype: 'some_future_event', message: 'hello' }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.content).toBe('hello')
      expect(entries[0]!.metadata?.subtype).toBe('some_future_event')
    })

    test('status with text', () => {
      const entries = parseAll(
        normalizer,
        line({ type: 'system', subtype: 'status', status: 'Working...' }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.content).toBe('Working...')
    })

    // `status` carries the CLI's spinner label as its whole payload. One
    // `requesting` lands per API request, so a long turn buries the chat in
    // them.
    test('the activity indicator is suppressed', () => {
      for (const status of ['requesting', 'status']) {
        expect(normalizer.parse(line({ type: 'system', subtype: 'status', status }))).toBeNull()
      }
    })

    test('compacting still surfaces — it explains a long pause', () => {
      const entries = parseAll(
        normalizer,
        line({ type: 'system', subtype: 'status', status: 'compacting' }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.content).toBe('compacting')
      expect(entries[0]!.metadata?.subtype).toBe('status')
    })

    test('hook_response with output', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'system',
          subtype: 'hook_response',
          output: 'hook result',
          hook_name: 'pre-commit',
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.content).toBe('hook result')
      expect(entries[0]!.metadata?.hookName).toBe('pre-commit')
    })

    test('ambient tasks do not delay review', () => {
      const tasks = [{ task_id: 'ambient', ambient: true }, { task_id: 'user' }]
      const event = normalizer.parse(line({ type: 'system', subtype: 'background_tasks_changed', tasks }))
      expect(event).toMatchObject({ metadata: { backgroundTasks: ['user'] } })
    })

    test('session_state_changed with state=idle is distinct from a result', () => {
      const entries = parseAll(
        normalizer,
        line({
          type: 'system',
          subtype: 'session_state_changed',
          state: 'idle',
          session_id: 'sess-1',
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('system-message')
      expect(entries[0]!.metadata?.turnCompleted).toBeUndefined()
      expect(entries[0]!.metadata?.state).toBe('idle')
    })

    test('session_state_changed carries active and waiting states', () => {
      const running = normalizer.parse(
        line({
          type: 'system',
          subtype: 'session_state_changed',
          state: 'running',
        }),
      )
      expect(running).toMatchObject({ metadata: { state: 'running' } })

      const awaiting = normalizer.parse(
        line({
          type: 'system',
          subtype: 'session_state_changed',
          state: 'requires_action',
        }),
      )
      expect(awaiting).toMatchObject({ metadata: { state: 'requires_action' } })
    })
  })

  describe('result error handling', () => {
    test('error result with error details', () => {
      const normalizer = new ClaudeLogNormalizer()
      const entries = parseAll(
        normalizer,
        line({
          type: 'result',
          subtype: 'error',
          is_error: true,
          errors: ['Something went wrong'],
        }),
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]!.entryType).toBe('error-message')
      expect(entries[0]!.content).toContain('Something went wrong')
      expect(entries[0]!.metadata?.isError).toBe(true)
    })
  })
})

describe('generateToolContent — SDK 0.2.113 new tools', () => {
  test('ScheduleWakeup with delay + reason', () => {
    expect(generateToolContent('ScheduleWakeup', { delaySeconds: 120, reason: 'poll build' }))
      .toBe('wake in 120s — poll build')
  })

  test('ScheduleWakeup with delay only', () => {
    expect(generateToolContent('ScheduleWakeup', { delaySeconds: 60 })).toBe('wake in 60s')
  })

  test('ScheduleWakeup with neither — falls back to tool name', () => {
    expect(generateToolContent('ScheduleWakeup', {})).toBe('ScheduleWakeup')
  })

  test('Monitor by task_id', () => {
    expect(generateToolContent('Monitor', { task_id: 'abc123' })).toBe('monitor abc123')
  })

  test('Monitor by command fallback', () => {
    expect(generateToolContent('Monitor', { command: 'bun test' })).toBe('monitor bun test')
  })

  test('Monitor with no fields', () => {
    expect(generateToolContent('Monitor', {})).toBe('Monitor')
  })

  test('TaskOutput extracts task_id', () => {
    expect(generateToolContent('TaskOutput', { task_id: 't-1', block: true, timeout: 1000 }))
      .toBe('output t-1')
  })

  test('TaskStop extracts task_id (or legacy shell_id)', () => {
    expect(generateToolContent('TaskStop', { task_id: 't-1' })).toBe('stop t-1')
    expect(generateToolContent('TaskStop', { shell_id: 's-9' })).toBe('stop s-9')
  })

  test('AskUserQuestion extracts first question', () => {
    expect(generateToolContent('AskUserQuestion', {
      questions: [
        { question: 'Which DB?', header: 'DB', options: [] },
      ],
    })).toBe('Which DB?')
  })

  test('AskUserQuestion indicates multiple questions', () => {
    expect(generateToolContent('AskUserQuestion', {
      questions: [
        { question: 'Which DB?' },
        { question: 'Which cache?' },
      ],
    })).toBe('Which DB? (+1)')
  })

  test('EnterWorktree by path', () => {
    expect(generateToolContent('EnterWorktree', { path: '/tmp/wt-1' })).toBe('worktree: /tmp/wt-1')
  })

  test('EnterWorktree without path/name → new', () => {
    expect(generateToolContent('EnterWorktree', {})).toBe('EnterWorktree (new)')
  })

  test('ExitWorktree reports action', () => {
    expect(generateToolContent('ExitWorktree', { action: 'remove' })).toBe('worktree remove')
    expect(generateToolContent('ExitWorktree', {})).toBe('worktree exit')
  })
})

describe('generateToolContent — Agent (sub-agent)', () => {
  test('description only — legacy compatible body', () => {
    expect(generateToolContent('Agent', { description: 'Investigate bug' }))
      .toBe('Investigate bug')
  })

  test('subagent_type surfaces as prefix', () => {
    expect(generateToolContent('Agent', {
      description: 'Find files',
      subagent_type: 'Explore',
    })).toBe('[Explore] Find files')
  })

  test('model + background + worktree render as trailing flags', () => {
    expect(generateToolContent('Agent', {
      description: 'Plan migration',
      subagent_type: 'Plan',
      model: 'opus',
      run_in_background: true,
      isolation: 'worktree',
    })).toBe('[Plan] Plan migration (opus, bg, worktree)')
  })

  test('name is rendered as "as <name>"', () => {
    expect(generateToolContent('Agent', {
      description: 'Reviewer',
      subagent_type: 'code-reviewer',
      name: 'reviewer-1',
    })).toBe('[code-reviewer] Reviewer (as reviewer-1)')
  })

  test('falls back to prompt when description missing', () => {
    expect(generateToolContent('Agent', {
      prompt: 'Do the thing',
      subagent_type: 'general-purpose',
    })).toBe('[general-purpose] Do the thing')
  })

  test('empty input falls back to literal "Agent"', () => {
    expect(generateToolContent('Agent', {})).toBe('Agent')
  })

  test('ignores unknown isolation values', () => {
    expect(generateToolContent('Agent', {
      description: 'x',
      isolation: 'container',
    })).toBe('x')
  })
})
