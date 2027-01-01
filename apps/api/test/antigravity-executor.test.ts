import { describe, expect, test } from 'bun:test'
import { parseAntigravityModels } from '@/engines/executors/antigravity/executor'
import { AntigravityLogNormalizer } from '@/engines/executors/antigravity/normalize'
import { isTurnCompletionEntry } from '@/engines/issue/streams/classification'
import './setup'

describe('Antigravity model discovery', () => {
  test('uses the machine-readable catalog without pinning an account-specific default', () => {
    const stdout = JSON.stringify({
      status: 'SUCCESS',
      command: { data: { models: [{ id: 'example-high', label: 'Example (High)' }, { id: 'example-low' }, {}] } },
    })
    expect(parseAntigravityModels(stdout)).toEqual([
      { id: 'example-high', name: 'Example (High)' },
      { id: 'example-low', name: 'example-low' },
    ])
    expect(parseAntigravityModels('{"status":"ERROR","error":"Authentication required"}')).toEqual([])
  })
})

describe('Antigravity NDJSON', () => {
  test('uses the assigned conversation ID and emits each assistant step once', () => {
    const adapter = new AntigravityLogNormalizer()
    const init = adapter.parse('{"event":"init","conversation_id":"external-id","init":{"cwd":"/work"}}')
    expect(init).toMatchObject({ externalSessionId: 'external-id', metadata: { subtype: 'init', cwd: '/work' } })
    expect(adapter.parse('{"event":"step_update","step_update":{"step_type":"agent_response","step_index":2,"state":"ACTIVE","text_delta":"Hello "}}'))
      .toMatchObject({ metadata: { subtype: 'heartbeat' } })
    expect(adapter.parse('{"event":"step_update","step_update":{"step_type":"agent_response","step_index":2,"state":"DONE","text_delta":"world"}}'))
      .toMatchObject({ entryType: 'assistant-message', content: 'Hello world' })
    const result = adapter.parse('{"event":"result","result":{"status":"SUCCESS","response":"Hello world","num_turns":1,"usage":{"input_tokens":10,"output_tokens":2}}}')
    expect(result).toEqual([expect.objectContaining({
      entryType: 'system-message',
      metadata: expect.objectContaining({ turnCompleted: true, inputTokens: 10, outputTokens: 2 }),
    })])
  })

  test('reports tool calls and outputs with the same ID', () => {
    const adapter = new AntigravityLogNormalizer()
    const result = adapter.parse('{"event":"step_update","step_update":{"step_type":"tool","step_index":4,"state":"DONE","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"ls"},"output":"file.txt"}}}')
    expect(result).toMatchObject([
      { toolAction: { kind: 'command-run', command: 'ls' }, toolDetail: { toolCallId: 'agy-step-4', isResult: false } },
      { content: 'file.txt', toolDetail: { toolCallId: 'agy-step-4', isResult: true } },
    ])
  })

  test('uses only current step usage on resume and reports terminal failures', () => {
    const adapter = new AntigravityLogNormalizer()
    adapter.parse('{"event":"step_update","step_update":{"step_type":"agent_response","step_index":7,"state":"DONE","usage":{"input_tokens":5,"output_tokens":1}}}')
    const entries = adapter.parse('{"event":"result","result":{"status":"ERROR","error":"Authentication required","num_turns":2,"usage":{"input_tokens":105,"output_tokens":21}}}')
    expect(entries).toEqual([expect.objectContaining({
      entryType: 'error-message',
      content: 'Authentication required',
      metadata: expect.objectContaining({ isError: true, inputTokens: 5, outputTokens: 1 }),
    })])
    if (!Array.isArray(entries) || !entries[0]) throw new Error('Expected a result entry')
    expect(isTurnCompletionEntry(entries[0])).toBe(true)
  })
})
