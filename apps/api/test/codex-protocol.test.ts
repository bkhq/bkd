import { describe, expect, test } from 'bun:test'
import { CodexProtocolHandler } from '@/engines/executors/codex'
import { toSpawnedProtocolHandler } from '@/engines/executors/codex/executor'

/** Create a mock stdin (FileSink-like) that captures written data. */
function createMockStdin() {
  const written: string[] = []
  return {
    sink: {
      write(data: string) {
        written.push(data)
      },
      flush() {},
      end() {},
    } as unknown as import('bun').FileSink,
    written,
  }
}

/** Create a mock stdout (ReadableStream) that we can push data into. */
function createMockStdout() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
  })

  const encoder = new TextEncoder()
  return {
    stream,
    push(line: string) {
      controller.enqueue(encoder.encode(`${line}\n`))
    },
    close() {
      controller.close()
    },
  }
}

/** Small delay for async background reader processing. */
const tick = () => new Promise(r => setTimeout(r, 30))

describe('CodexProtocolHandler', () => {
  test('initialize sends request and resolves on response', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    // Start initialize — it will send request id=1
    const initPromise = handler.initialize()
    await tick()

    // Verify the request was written
    expect(written.length).toBeGreaterThanOrEqual(1)
    const req = JSON.parse(written[0]!)
    expect(req.id).toBe(1)
    expect(req.method).toBe('initialize')
    expect(req.params.clientInfo.name).toBe('bkd')

    // Simulate server response
    stdout.push(JSON.stringify({ id: 1, result: { userAgent: 'codex/1.0' } }))

    const result = await initPromise
    expect(result.userAgent).toBe('codex/1.0')

    // After initialize resolves, it sends 'initialized' notification
    // written[0] = initialize request, written[1] = initialized notification
    expect(written.length).toBeGreaterThanOrEqual(2)
    const notif = JSON.parse(written[1]!)
    expect(notif.method).toBe('initialized')
    expect(notif.id).toBeUndefined()

    handler.close()
    stdout.close()
  })

  test('startThread resolves thread ID and stores it', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    const threadPromise = handler.startThread({ model: 'o3', cwd: '/tmp' })
    await tick()

    // Verify the request
    const req = JSON.parse(written[0]!)
    expect(req.method).toBe('thread/start')
    expect(req.params.model).toBe('o3')
    expect(req.params.cwd).toBe('/tmp')

    // Simulate response
    stdout.push(JSON.stringify({ id: req.id, result: { thread: { id: 'thread-abc' } } }))

    const result = await threadPromise
    expect(result.threadId).toBe('thread-abc')
    expect(handler.threadId).toBe('thread-abc')

    handler.close()
    stdout.close()
  })

  test('startThread throws when thread.id is missing', async () => {
    const { sink } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    const threadPromise = handler.startThread({})
    await tick()

    // Response without thread.id
    stdout.push(JSON.stringify({ id: 1, result: {} }))

    await expect(threadPromise).rejects.toThrow('thread/start response missing thread.id')

    handler.close()
    stdout.close()
  })

  test('startTurn resolves turn ID and stores it', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    const turnPromise = handler.startTurn('thread-abc', 'Hello world')
    await tick()

    const req = JSON.parse(written[0]!)
    expect(req.method).toBe('turn/start')
    expect(req.params.threadId).toBe('thread-abc')
    expect(req.params.input).toEqual([{ type: 'text', text: 'Hello world' }])

    // Simulate response
    stdout.push(JSON.stringify({ id: req.id, result: { turn: { id: 'turn-001' } } }))

    const turnId = await turnPromise
    expect(turnId).toBe('turn-001')
    expect(handler.turnId).toBe('turn-001')

    handler.close()
    stdout.close()
  })

  test('auto-approves command execution approval requests', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
    await tick()

    // Server sends approval request
    stdout.push(
      JSON.stringify({
        id: 99,
        method: 'item/commandExecution/requestApproval',
        params: { command: ['ls', '-la'] },
      }),
    )
    await tick()

    // Handler should have auto-approved
    const approvalResp = written.find((w) => {
      try {
        const p = JSON.parse(w)
        return p.id === 99 && p.result?.decision === 'accept'
      } catch {
        return false
      }
    })
    expect(approvalResp).toBeTruthy()

    handler.close()
    stdout.close()
  })

  test('grants item/permissions/requestApproval with the requested profile', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
    await tick()

    const requested = {
      network: { allowAll: true },
      fileSystem: { write: ['/tmp/work'] },
    }
    stdout.push(
      JSON.stringify({
        id: 120,
        method: 'item/permissions/requestApproval',
        params: {
          threadId: 't1',
          turnId: 'turn-1',
          itemId: 'call-1',
          reason: 'needs network',
          permissions: requested,
        },
      }),
    )
    await tick()

    const grant = written
      .map((w) => {
        try {
          return JSON.parse(w)
        } catch {
          return null
        }
      })
      .find(p => p?.id === 120)
    expect(grant).toBeTruthy()
    expect(grant.error).toBeUndefined()
    expect(grant.result.permissions).toEqual(requested)
    expect(grant.result.scope).toBe('session')

    handler.close()
    stdout.close()
  })

  test('declines mcpServer/elicitation/request instead of erroring', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
    await tick()

    stdout.push(
      JSON.stringify({
        id: 121,
        method: 'mcpServer/elicitation/request',
        params: { serverName: 'directus', message: 'pick one' },
      }),
    )
    await tick()

    const resp = written
      .map((w) => {
        try {
          return JSON.parse(w)
        } catch {
          return null
        }
      })
      .find(p => p?.id === 121)
    expect(resp).toBeTruthy()
    expect(resp.error).toBeUndefined()
    expect(resp.result.action).toBe('decline')

    handler.close()
    stdout.close()
  })

  test('auto-approves file change approval requests', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
    await tick()

    // Server sends file change approval
    stdout.push(
      JSON.stringify({
        id: 100,
        method: 'item/fileChange/requestApproval',
        params: { path: '/tmp/test.ts' },
      }),
    )
    await tick()

    const approvalResp = written.find((w) => {
      try {
        const p = JSON.parse(w)
        return p.id === 100 && p.result?.decision === 'accept'
      } catch {
        return false
      }
    })
    expect(approvalResp).toBeTruthy()

    handler.close()
    stdout.close()
  })

  test('rejects unknown server requests with error', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
    await tick()

    // Server sends unknown request
    stdout.push(
      JSON.stringify({
        id: 200,
        method: 'unknown/method',
        params: {},
      }),
    )
    await tick()

    const errorResp = written.find((w) => {
      try {
        const p = JSON.parse(w)
        return p.id === 200 && p.error?.code === -32601
      } catch {
        return false
      }
    })
    expect(errorResp).toBeTruthy()

    handler.close()
    stdout.close()
  })

  test('notifications are pushed to the notifications stream', async () => {
    const { sink } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    // Get a reader for the notifications stream
    const reader = handler.notifications.getReader()
    const decoder = new TextDecoder()

    await tick()

    // Push a notification (no id)
    const notification = {
      method: 'item/agentMessage/delta',
      params: { delta: 'hello' },
    }
    stdout.push(JSON.stringify(notification))
    await tick()

    // Read from notifications — should get the notification line
    const { value, done } = await reader.read()
    expect(done).toBe(false)
    const text = decoder.decode(value).trim()
    const parsed = JSON.parse(text)
    expect(parsed.method).toBe('item/agentMessage/delta')

    reader.releaseLock()
    handler.close()
    stdout.close()
  })

  test('turn/started notification sets turnId from params.turn.id', async () => {
    const { sink } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
    const reader = handler.notifications.getReader()

    stdout.push(
      JSON.stringify({
        method: 'turn/started',
        params: { threadId: 't1', turn: { id: 'turn-nested', status: 'inProgress' } },
      }),
    )
    await tick()
    await reader.read()

    expect(handler.turnId).toBe('turn-nested')

    reader.releaseLock()
    handler.close()
    stdout.close()
  })

  test('turn/completed notification clears turnId', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    // Start a turn to set turnId
    const turnPromise = handler.startTurn('t1', 'test')
    await tick()
    const req = JSON.parse(written[0]!)
    stdout.push(JSON.stringify({ id: req.id, result: { turn: { id: 'turn-x' } } }))
    await turnPromise

    expect(handler.turnId).toBe('turn-x')

    // Start reading notifications to consume the stream
    const reader = handler.notifications.getReader()

    // Push turn/completed notification
    stdout.push(JSON.stringify({ method: 'turn/completed', params: {} }))
    await tick()

    // Read and discard the notification
    await reader.read()

    expect(handler.turnId).toBeUndefined()

    reader.releaseLock()
    handler.close()
    stdout.close()
  })

  test('close rejects pending requests', async () => {
    const { sink } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    // Start a request that won't get a response
    const promise = handler.startThread({ model: 'test' })
    await tick()

    // Close before response arrives
    handler.close()

    await expect(promise).rejects.toThrow('Connection closed')

    stdout.close()
  })

  test('RPC error response rejects the pending promise', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    const promise = handler.startThread({})
    await tick()

    const req = JSON.parse(written[0]!)
    stdout.push(
      JSON.stringify({
        id: req.id,
        error: { code: -1, message: 'thread creation failed' },
      }),
    )

    await expect(promise).rejects.toThrow('thread creation failed')

    handler.close()
    stdout.close()
  })

  test('non-JSON lines are pushed through notifications', async () => {
    const { sink } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
    const reader = handler.notifications.getReader()
    const decoder = new TextDecoder()

    await tick()

    stdout.push('some plain text output')
    await tick()

    const { value } = await reader.read()
    expect(decoder.decode(value).trim()).toBe('some plain text output')

    reader.releaseLock()
    handler.close()
    stdout.close()
  })

  test('resumeThread stores the thread ID', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    const resumePromise = handler.resumeThread('existing-thread')
    await tick()

    const req = JSON.parse(written[0]!)
    expect(req.method).toBe('thread/resume')
    expect(req.params.threadId).toBe('existing-thread')

    stdout.push(JSON.stringify({ id: req.id, result: {} }))

    await resumePromise
    expect(handler.threadId).toBe('existing-thread')

    handler.close()
    stdout.close()
  })

  test('resumeThread re-sends the thread config (sandbox/approval/model/cwd)', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    const resumePromise = handler.resumeThread('existing-thread', {
      model: 'gpt-5.6-sol',
      cwd: '/work/repo',
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
    })
    await tick()

    const req = JSON.parse(written[0]!)
    expect(req.method).toBe('thread/resume')
    expect(req.params).toEqual({
      threadId: 'existing-thread',
      // BKD never reads the hydrated history; full hydration is deprecated.
      excludeTurns: true,
      model: 'gpt-5.6-sol',
      cwd: '/work/repo',
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
    })

    stdout.push(JSON.stringify({ id: req.id, result: {} }))
    await resumePromise

    handler.close()
    stdout.close()
  })

  test('sendUserMessage starts a new turn on existing thread', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    // Manually set threadId by sending a request and responding
    const threadPromise = handler.startThread({})
    await tick()
    const req = JSON.parse(written[0]!)
    stdout.push(JSON.stringify({ id: req.id, result: { thread: { id: 'thread-msg' } } }))
    await threadPromise

    // Now send a user message
    handler.sendUserMessage('follow up question')
    await tick()

    // Should have sent a turn/start request
    const turnReq = written.find((w) => {
      try {
        const p = JSON.parse(w)
        return p.method === 'turn/start' && p.params.input?.[0]?.text === 'follow up question'
      } catch {
        return false
      }
    })
    expect(turnReq).toBeTruthy()

    // Respond to the fire-and-forget turn/start so close() doesn't reject a pending request
    const turnReqParsed = JSON.parse(turnReq!)
    stdout.push(
      JSON.stringify({
        id: turnReqParsed.id,
        result: { turn: { id: 'turn-follow' } },
      }),
    )
    await tick()

    handler.close()
    stdout.close()
  })

  // ------------------------------------------------------------------
  // New protocol features: forkThread, getAccount, toolRequestUserInput
  // ------------------------------------------------------------------

  test('forkThread sends thread/fork with threadId and returns new threadId', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    const forkPromise = handler.forkThread({
      threadId: 'original-thread',
      model: 'gpt-5.3',
      sandbox: 'danger-full-access',
    })
    await tick()

    const req = JSON.parse(written[0]!)
    expect(req.method).toBe('thread/fork')
    expect(req.params.threadId).toBe('original-thread')
    expect(req.params.model).toBe('gpt-5.3')
    expect(req.params.sandbox).toBe('danger-full-access')

    stdout.push(
      JSON.stringify({
        id: req.id,
        result: { thread: { id: 'forked-thread' }, model: 'gpt-5.3' },
      }),
    )

    const result = await forkPromise
    expect(result.threadId).toBe('forked-thread')
    expect(result.model).toBe('gpt-5.3')
    expect(handler.threadId).toBe('forked-thread')

    handler.close()
    stdout.close()
  })

  test('forkThread throws when thread.id is missing', async () => {
    const { sink } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    const forkPromise = handler.forkThread({ threadId: 'orig' })
    await tick()

    stdout.push(JSON.stringify({ id: 1, result: {} }))

    await expect(forkPromise).rejects.toThrow('thread/fork response missing thread.id')

    handler.close()
    stdout.close()
  })

  test('getAccount sends account/read and returns auth status', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    const accountPromise = handler.getAccount()
    await tick()

    const req = JSON.parse(written[0]!)
    expect(req.method).toBe('account/read')
    expect(req.params.refreshToken).toBe(false)

    stdout.push(
      JSON.stringify({
        id: req.id,
        result: { requiresOpenaiAuth: false, account: { name: 'test' } },
      }),
    )

    const account = await accountPromise
    expect(account.requiresOpenaiAuth).toBe(false)
    expect(account.account).toEqual({ name: 'test' })

    handler.close()
    stdout.close()
  })

  test('getAccount handles snake_case response', async () => {
    const { sink } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    const accountPromise = handler.getAccount()
    await tick()

    stdout.push(
      JSON.stringify({
        id: 1,
        result: { requires_openai_auth: true, account: null },
      }),
    )

    const account = await accountPromise
    expect(account.requiresOpenaiAuth).toBe(true)
    expect(account.account).toBeNull()

    handler.close()
    stdout.close()
  })

  test('answers item/tool/requestUserInput with empty answers map', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
    await tick()

    stdout.push(
      JSON.stringify({
        id: 300,
        method: 'item/tool/requestUserInput',
        params: { questions: [{ id: 'q1', prompt: 'Enter value' }] },
      }),
    )
    await tick()

    const resp = written.find((w) => {
      try {
        const p = JSON.parse(w)
        return p.id === 300 && p.result && typeof p.result.answers === 'object'
      } catch {
        return false
      }
    })
    expect(resp).toBeTruthy()

    handler.close()
    stdout.close()
  })

  test('auto-approves legacy execCommandApproval with ReviewDecision "approved"', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
    await tick()

    stdout.push(
      JSON.stringify({
        id: 301,
        method: 'execCommandApproval',
        params: { command: ['ls'], cwd: '/tmp' },
      }),
    )
    await tick()

    const resp = written.find((w) => {
      try {
        const p = JSON.parse(w)
        return p.id === 301 && p.result?.decision === 'approved'
      } catch {
        return false
      }
    })
    expect(resp).toBeTruthy()

    handler.close()
    stdout.close()
  })

  test('auto-approves legacy applyPatchApproval with ReviewDecision "approved"', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
    await tick()

    stdout.push(
      JSON.stringify({
        id: 302,
        method: 'applyPatchApproval',
        params: { changes: {} },
      }),
    )
    await tick()

    const resp = written.find((w) => {
      try {
        const p = JSON.parse(w)
        return p.id === 302 && p.result?.decision === 'approved'
      } catch {
        return false
      }
    })
    expect(resp).toBeTruthy()

    handler.close()
    stdout.close()
  })

  test('startThread returns model from response', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    const threadPromise = handler.startThread({
      model: 'gpt-5.3-codex',
      sandbox: 'danger-full-access',
      approvalPolicy: 'never',
    })
    await tick()

    const req = JSON.parse(written[0]!)
    expect(req.params.sandbox).toBe('danger-full-access')
    expect(req.params.approvalPolicy).toBe('never')

    stdout.push(
      JSON.stringify({
        id: req.id,
        result: { thread: { id: 'thr-new' }, model: 'gpt-5.3-codex' },
      }),
    )

    const result = await threadPromise
    expect(result.threadId).toBe('thr-new')
    expect(result.model).toBe('gpt-5.3-codex')

    handler.close()
    stdout.close()
  })

  test('thread/started notification sets threadId if not already set', async () => {
    const { sink } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
    const reader = handler.notifications.getReader()

    await tick()
    expect(handler.threadId).toBeUndefined()

    stdout.push(
      JSON.stringify({
        method: 'thread/started',
        params: { thread: { id: 'notif-thread' } },
      }),
    )
    await tick()
    await reader.read()

    expect(handler.threadId).toBe('notif-thread')

    reader.releaseLock()
    handler.close()
    stdout.close()
  })

  test('interrupt sends turn/interrupt request', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    const interruptPromise = handler.interrupt('thr-1', 'turn-1')
    await tick()

    const req = JSON.parse(written[0]!)
    expect(req.method).toBe('turn/interrupt')
    expect(req.params.threadId).toBe('thr-1')
    expect(req.params.turnId).toBe('turn-1')

    stdout.push(JSON.stringify({ id: req.id, result: {} }))
    await interruptPromise

    handler.close()
    stdout.close()
  })

  test('initialize sends the experimentalApi capability', async () => {
    const { sink, written } = createMockStdin()
    const stdout = createMockStdout()

    const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)

    const initPromise = handler.initialize()
    await tick()

    const req = JSON.parse(written[0]!)
    // Schema field is camelCase (InitializeCapabilities, codex 0.144.x);
    // snake_case is silently ignored by the server.
    expect(req.params.capabilities.experimentalApi).toBe(true)

    stdout.push(JSON.stringify({ id: 1, result: { userAgent: 'codex/2.0' } }))
    await initPromise

    handler.close()
    stdout.close()
  })

  describe('liveness (onActivity)', () => {
    test('a content-free message refreshes activity', async () => {
      const { sink } = createMockStdin()
      const stdout = createMockStdout()
      const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
      let calls = 0
      handler.onActivity = () => {
        calls++
      }

      // Reasoning item with no displayable text — the normalizer drops it,
      // but it still proves the process is working.
      stdout.push(JSON.stringify({
        method: 'item/completed',
        params: { item: { type: 'reasoning', id: 'r1', summary: [], content: [] } },
      }))
      await tick()

      expect(calls).toBe(1)
      handler.close()
    })

    test('an unparseable line refreshes activity', async () => {
      const { sink } = createMockStdin()
      const stdout = createMockStdout()
      const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
      let calls = 0
      handler.onActivity = () => {
        calls++
      }

      stdout.push('not json at all')
      await tick()

      expect(calls).toBe(1)
      handler.close()
    })

    test('the spawned-process wrapper forwards onActivity to the handler', async () => {
      const { sink } = createMockStdin()
      const stdout = createMockStdout()
      const handler = new CodexProtocolHandler(sink, stdout.stream, 5000)
      const wrapper = toSpawnedProtocolHandler(handler, 'issue-1')
      expect(wrapper.onActivity).toBeUndefined()

      let calls = 0
      // register() assigns onActivity on the wrapper, not on the handler
      wrapper.onActivity = () => {
        calls++
      }
      stdout.push(JSON.stringify({ method: 'thread/tokenUsage/updated', params: {} }))
      await tick()

      expect(calls).toBe(1)
      expect(wrapper.onActivity).toBeDefined()
      handler.close()
    })
  })
})

describe('Codex turn ownership', () => {
  const turn = (threadId: string, id: string, status: string) => JSON.stringify({
    method: status === 'inProgress' ? 'turn/started' : 'turn/completed',
    params: { threadId, turn: { id, status } },
  })

  test('foreign, late and duplicate events never reach the main turn consumer', async () => {
    const stdout = createMockStdout()
    const handler = new CodexProtocolHandler(createMockStdin().sink, stdout.stream)
    const resume = handler.resumeThread('main')
    stdout.push(JSON.stringify({ id: 1, result: { thread: { id: 'main' } } }))
    await resume
    const a = turn('main', 'a', 'inProgress')
    const b = turn('main', 'b', 'inProgress')
    const end = turn('main', 'b', 'interrupted')
    stdout.push(a)
    stdout.push(b)
    stdout.push(turn('child', 'c', 'inProgress'))
    stdout.push(turn('child', 'c', 'failed'))
    stdout.push(JSON.stringify({ method: 'thread/status/changed', params: { threadId: 'child', status: { type: 'active' } } }))
    stdout.push(turn('main', 'a', 'completed'))
    stdout.push(JSON.stringify({ method: 'turn/completed', params: { threadId: 'main', turn: { status: 'completed' } } }))
    stdout.push(JSON.stringify({ method: 'turn/completed', params: { threadId: 'main', turn: { id: 'b', status: 'inProgress' } } }))
    await tick()
    expect(handler.turnId).toBe('b')
    stdout.push(end)
    stdout.push(end)
    stdout.close()
    const lines = (await new Response(handler.notifications).text()).trim().split('\n')
    expect(lines.slice(1)).toEqual([a, b, end])
    expect(handler.turnId).toBeUndefined()
  })

  test('a batched start response cannot resurrect a finished turn', async () => {
    const stdout = createMockStdout()
    const handler = new CodexProtocolHandler(createMockStdin().sink, stdout.stream)
    const start = handler.startTurn('main', 'prompt')
    stdout.push([
      JSON.stringify({ id: 1, result: { turn: { id: 'a' } } }),
      turn('main', 'a', 'inProgress'),
      turn('main', 'a', 'completed'),
    ].join('\n'))
    expect(await start).toBe('a')
    expect(handler.turnId).toBeUndefined()
    stdout.close()
  })
})
