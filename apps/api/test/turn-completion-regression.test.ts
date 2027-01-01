import { beforeAll, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { db } from '@/db'
import { getPendingMessages } from '@/db/pending-messages'
import {
  issueLogs as issueLogsTable,
  issues as issuesTable,
  projects as projectsTable,
} from '@/db/schema'
import { AntigravityLogNormalizer } from '@/engines/executors/antigravity/normalize'
import { ClaudeLogNormalizer } from '@/engines/executors/claude'
import { CodexLogNormalizer } from '@/engines/executors/codex'
import type { EngineContext } from '@/engines/issue/context'
import { monitorCompletion } from '@/engines/issue/lifecycle/completion-monitor'
import {
  flushSettleTimer,
  handleBackgroundTasks,
  handleTurnCompleted,
  handleTurnRestarted,
  makeStreamHooks,
  releaseBackgroundHold,
} from '@/engines/issue/lifecycle/turn-completion'
import { registerFailureDetectStage } from '@/engines/issue/pipeline/failure-detect'
import { killExistingSubprocessForIssue } from '@/engines/issue/process/guards'
import { dispatch } from '@/engines/issue/state'
import { ExecutionStore } from '@/engines/issue/store/execution-store'
import {
  isTurnCompletionEntry,
  isTurnRestartEntry,
  readBackgroundTaskIds,
} from '@/engines/issue/streams/classification'
import { consumeStream } from '@/engines/issue/streams/consumer'
import type { ManagedProcess } from '@/engines/issue/types'
import type { NormalizedLogEntry } from '@/engines/types'
import { appEvents } from '@/events'
import { waitFor } from './helpers'
import './setup'

let projectId: string

beforeAll(async () => {
  const [p] = await db
    .insert(projectsTable)
    .values({
      name: 'Turn Completion Regression Project',
      alias: `turn-completion-reg-${Date.now()}`,
    })
    .returning()
  projectId = p!.id
})

async function createWorkingIssue(title: string, engineType = 'codex') {
  const [maxRow] = await db.select({ maxNum: db.$count(issuesTable) }).from(issuesTable)
  const issueNumber = (maxRow?.maxNum ?? 0) + 1

  const [issue] = await db
    .insert(issuesTable)
    .values({
      projectId,
      statusId: 'working',
      issueNumber,
      title,
      engineType,
      sessionStatus: 'running',
      prompt: title,
      externalSessionId: `sess-${Date.now()}`,
      model: 'auto',
    })
    .returning()
  return issue!
}

async function insertPendingMessage(issueId: string, content: string) {
  await db.insert(issueLogsTable).values({
    issueId,
    turnIndex: 0,
    entryIndex: 0,
    entryType: 'user-message',
    content,
    metadata: JSON.stringify({ type: 'pending' }),
    visible: 1,
  })
}

function makeManaged(executionId: string, issueId: string): ManagedProcess {
  return {
    executionId,
    issueId,
    engineType: 'codex',
    process: {
      subprocess: { exited: Promise.resolve(0) },
    } as any,
    state: 'running',
    startedAt: new Date(),
    logs: new ExecutionStore(executionId),
    retryCount: 0,
    turnInFlight: true,
    queueCancelRequested: false,
    logicalFailure: false,
    turnSettled: false,
    slashCommands: [],
    agents: [],
    plugins: [],
    keepAlive: false,
    lastActivityAt: new Date(),
    pendingInputs: [],
    backgroundTasks: new Set<string>(),
    autoMovedToReview: false,
  }
}

function makeCtx(
  executionId: string,
  managed: ManagedProcess,
  overrides: Partial<EngineContext> = {},
): EngineContext {
  return {
    pm: {
      get: (id: string) => (id === executionId ? ({ meta: managed } as any) : undefined),
      getActiveInGroup: () => [],
      markCompleted: () => {},
      markFailed: () => {},
    } as any,
    startsInFlight: new Map(),
    issueOpLocks: new Map(),
    entryCounters: new Map(),
    turnIndexes: new Map(),
    userMessageIds: new Map(),
    lastErrors: new Map(),
    lockDepth: new Map(),
    ...overrides,
  } as EngineContext
}

async function statusOf(issueId: string) {
  const [row] = await db
    .select({ statusId: issuesTable.statusId, sessionStatus: issuesTable.sessionStatus })
    .from(issuesTable)
    .where(eq(issuesTable.id, issueId))
  return row
}

function entry(metadata: Record<string, unknown>): NormalizedLogEntry {
  return {
    entryType: 'system-message',
    content: '',
    turnIndex: 0,
    timestamp: new Date().toISOString(),
    metadata,
  }
}

describe('turn completion pending-flush regression', () => {
  test('failed auto-flush keeps DB pending rows for retry', async () => {
    const issue = await createWorkingIssue(`turn-completion-pending-${Date.now()}`)
    const pendingPrompt = `pending-msg-${Date.now()}`
    await insertPendingMessage(issue.id, pendingPrompt)

    const executionId = `exec-${Date.now()}`
    const managed = makeManaged(executionId, issue.id)
    const ctx = makeCtx(executionId, managed, {
      followUpIssue: async () => {
        throw new Error('forced auto-flush follow-up failure')
      },
    })

    handleTurnCompleted(ctx, issue.id, executionId)

    await waitFor(async () => {
      const [row] = await db
        .select({ statusId: issuesTable.statusId })
        .from(issuesTable)
        .where(eq(issuesTable.id, issue.id))
      return row?.statusId === 'review'
    }, 5000)

    const pending = await getPendingMessages(issue.id)
    expect(pending.length).toBeGreaterThanOrEqual(1)
    expect(pending.some(p => p.content === pendingPrompt)).toBe(true)
  })
})

describe('turn completion signal attribution', () => {
  test('a subagent-scoped result does not end the main turn', () => {
    expect(
      isTurnCompletionEntry(entry({ turnCompleted: true, resultSubtype: 'success' })),
    ).toBe(true)
    expect(
      isTurnCompletionEntry(
        entry({
          turnCompleted: true,
          resultSubtype: 'success',
          subagent: { toolCallId: 'toolu_01', type: 'general-purpose' },
        }),
      ),
    ).toBe(false)
  })

  test('reads the live background task set off background_tasks_changed', () => {
    expect(
      readBackgroundTaskIds(
        entry({ subtype: 'background_tasks_changed', backgroundTasks: ['t1', 't2'] }),
      ),
    ).toEqual(['t1', 't2'])
    expect(
      readBackgroundTaskIds(entry({ subtype: 'background_tasks_changed', backgroundTasks: [] })),
    ).toEqual([])
    expect(readBackgroundTaskIds(entry({ subtype: 'task_started', taskId: 't1' }))).toBeUndefined()
  })

  test('recognises a mid-stream init as the start of another turn', () => {
    expect(isTurnRestartEntry(entry({ subtype: 'init' }))).toBe(true)
    expect(isTurnRestartEntry(entry({ subtype: 'task_started' }))).toBe(false)
  })
})

describe('background task settlement hold', () => {
  test('holds settlement while a background task is live, settles on the follow-up turn', async () => {
    const issue = await createWorkingIssue(`bg-hold-${Date.now()}`)
    const executionId = `exec-bg-${Date.now()}`
    const managed = makeManaged(executionId, issue.id)
    const ctx = makeCtx(executionId, managed)

    handleBackgroundTasks(ctx, issue.id, executionId, ['bwuy4r6gx'])
    // The CLI's first `result` arrives while the background task is still live.
    handleTurnCompleted(ctx, issue.id, executionId)

    await Bun.sleep(500)
    expect((await statusOf(issue.id))?.statusId).toBe('working')
    expect(managed.turnInFlight).toBe(true)
    expect(managed.settleHeldAt).toBeDefined()

    // Task drains, the CLI runs another turn and emits its own `result`.
    handleBackgroundTasks(ctx, issue.id, executionId, [])
    handleTurnCompleted(ctx, issue.id, executionId)

    await waitFor(async () => (await statusOf(issue.id))?.statusId === 'review', 8000)
    expect(managed.settleHeldAt).toBeUndefined()
  })

  test('a cancelled turn settles even with tasks still live', async () => {
    const issue = await createWorkingIssue(`bg-cancel-${Date.now()}`)
    const executionId = `exec-bgcancel-${Date.now()}`
    const managed = makeManaged(executionId, issue.id)
    managed.lastInterruptAt = new Date()
    const ctx = makeCtx(executionId, managed)

    handleBackgroundTasks(ctx, issue.id, executionId, ['still-running'])
    handleTurnCompleted(ctx, issue.id, executionId)

    await waitFor(async () => (await statusOf(issue.id))?.statusId === 'review', 8000)
    expect(managed.settleHeldAt).toBeUndefined()
  })

  test('a timeout cannot declare success while the background task is live', async () => {
    const issue = await createWorkingIssue(`bg-cap-${Date.now()}`)
    const executionId = `exec-bgcap-${Date.now()}`
    const managed = makeManaged(executionId, issue.id)
    const ctx = makeCtx(executionId, managed)

    handleBackgroundTasks(ctx, issue.id, executionId, ['never-finishes'])
    handleTurnCompleted(ctx, issue.id, executionId)
    await Bun.sleep(300)
    expect((await statusOf(issue.id))?.statusId).toBe('working')

    releaseBackgroundHold(ctx, issue.id, executionId)

    expect(managed.turnInFlight).toBe(true)
    expect(managed.backgroundTasks.has('never-finishes')).toBe(true)
    handleBackgroundTasks(ctx, issue.id, executionId, [])
    releaseBackgroundHold(ctx, issue.id, executionId)
    await waitFor(async () => !!managed.settleTimer, 1000)
    flushSettleTimer(ctx, managed)
    await waitFor(async () => (await statusOf(issue.id))?.statusId === 'review', 1000)
  })
})

describe('turn reopen', () => {
  test('a new turn on a live process reverts the auto review', async () => {
    const issue = await createWorkingIssue(`reopen-${Date.now()}`)
    const executionId = `exec-reopen-${Date.now()}`
    const managed = makeManaged(executionId, issue.id)
    const ctx = makeCtx(executionId, managed)

    handleTurnCompleted(ctx, issue.id, executionId)
    await waitFor(async () => (await statusOf(issue.id))?.statusId === 'review', 8000)
    expect(managed.autoMovedToReview).toBe(true)

    handleTurnRestarted(ctx, issue.id, executionId)

    await waitFor(async () => {
      const row = await statusOf(issue.id)
      return row?.statusId === 'working' && row?.sessionStatus === 'running'
    }, 5000)
    expect(managed.turnSettled).toBe(false)
    expect(managed.turnInFlight).toBe(true)
    expect(managed.autoMovedToReview).toBe(false)
  })
})

const replayNormalizers = {
  'claude-code': ClaudeLogNormalizer,
  'codex': CodexLogNormalizer,
  'antigravity': AntigravityLogNormalizer,
}

async function replay(engine: keyof typeof replayNormalizers) {
  const { id } = await createWorkingIssue(engine, engine)
  const managed = makeManaged(`replay-${id}`, id)
  managed.engineType = engine
  const ctx = makeCtx(managed.executionId, managed)
  const parser = new replayNormalizers[engine]()
  const hooks = makeStreamHooks(ctx, id, managed.executionId)
  const entries: NormalizedLogEntry[] = []
  let onEntry: (entry: NormalizedLogEntry) => void
  registerFailureDetectStage(ctx, (callback) => {
    onEntry = (entry) => {
      entries.push(entry)
      callback({ issueId: id, executionId: managed.executionId, entry, streaming: false })
    }
    return () => {}
  })
  const feed = async (...frames: unknown[]) => {
    const raw = frames.map(frame => JSON.stringify(frame)).join('\n')
    await consumeStream(managed.executionId, id, new Response(raw).body!, line => parser.parse(line), {
      ...hooks,
      getManaged: () => managed,
      getTurnIndex: () => 0,
      onEntry,
      onStreamError: (err) => {
        throw err
      },
    })
    await Bun.sleep(0)
  }
  const checkRunning = async () => {
    expect(managed.turnInFlight).toBe(true)
    expect(managed.settleTimer).toBeUndefined()
    expect(await statusOf(id)).toEqual({ statusId: 'working', sessionStatus: 'running' })
  }
  const finish = async () => {
    await waitFor(async () => !!managed.settleTimer, 1000)
    flushSettleTimer(ctx, managed)
    await waitFor(async () => (await statusOf(id))?.statusId === 'review', 1000)
  }
  return { id, ctx, managed, entries, feed, checkRunning, finish }
}

const claudeState = (state: string) => ({ type: 'system', subtype: 'session_state_changed', state })
const result = { type: 'result', subtype: 'success', num_turns: 1 }
const init = { type: 'system', subtype: 'init' }
const tasks = (...ids: string[]) => ({
  type: 'system',
  subtype: 'background_tasks_changed',
  tasks: ids.map(task_id => ({ task_id })),
})

describe('automatic turn continuation', () => {
  test('Claude continuation outlives both timers without premature review or done', async () => {
    const { id, managed, feed, checkRunning, finish } = await replay('claude-code')
    const done: string[] = []
    const off = appEvents.on('done', (event) => {
      if (event.issueId === id) done.push(event.finalStatus)
    })
    try {
      const fixture = await Bun.file(`${import.meta.dir}/fixtures/claude-background-tasks.jsonl`).text()
      const frames = fixture.trim().split('\n').map(line => JSON.parse(line))
      await feed(...frames.slice(0, -1))
      await Bun.sleep(6200)
      await checkRunning()
      expect(managed.settleHeldAt).toBeUndefined()
      expect(managed.bgDrainTimer).toBeUndefined()
      expect(done).toEqual([])
      await feed(frames.at(-1))
      await finish()
      expect(done).toEqual(['completed'])
    } finally {
      off()
    }
  }, 10_000)

  test('Claude activity invalidates a held completion before or after drain', async () => {
    const { managed, feed, checkRunning, finish } = await replay('claude-code')
    await feed(claudeState('running'), init, tasks('bg'), result, claudeState('idle'))
    expect(managed.settleHeldAt).toBeDefined()
    await feed(claudeState('running'), init, tasks(), claudeState('requires_action'))
    await checkRunning()
    expect(managed.settleHeldAt).toBeUndefined()
    expect(managed.bgDrainTimer).toBeUndefined()
    await feed(claudeState('running'), result)
    await checkRunning()
    await feed(claudeState('idle'), claudeState('idle'))
    await finish()
  })

  test('Claude ignores late idle after a queued input and preserves BKD pending rows', async () => {
    const { id, ctx, managed, feed, checkRunning } = await replay('claude-code')
    const sent: string[] = []
    ctx.followUpIssue = async (_, prompt) => {
      sent.push(prompt)
      dispatch(managed, { type: 'START_TURN' })
      return { executionId: managed.executionId }
    }
    await insertPendingMessage(id, 'queued in BKD')
    await feed(init, { ...result, queued_turn_count: 2 }, claudeState('idle'))
    await checkRunning()
    expect(await getPendingMessages(id)).toHaveLength(1)
    await feed(claudeState('running'), init, { ...result, num_turns: 0, origin: { kind: 'task-notification' } })
    await checkRunning()
    expect(sent).toEqual([])
    await feed(claudeState('idle'), result)
    await waitFor(async () => sent.length > 0, 1000)
    expect(sent).toEqual(['queued in BKD'])
    expect(await getPendingMessages(id)).toHaveLength(0)
    expect(managed.settleTimer).toBeUndefined()
  })

  test('a repeated numbered Claude result cannot end the next turn', async () => {
    const { feed, checkRunning, finish } = await replay('claude-code')
    await feed(init, { ...result, result_index: 0 }, init, { ...result, result_index: 0 })
    await checkRunning()
    await feed({ ...result, result_index: 1 })
    await finish()
  })

  test('a real result takes precedence over the idle fallback while tasks drain', async () => {
    const { feed, managed, checkRunning, finish } = await replay('claude-code')
    await feed(claudeState('running'), init, tasks('bg'), claudeState('idle'), result, tasks())
    await checkRunning()
    expect(managed.idleFallbackTimer).toBeUndefined()
    expect(managed.bgDrainTimer).toBeDefined()
    await feed(init, result)
    await finish()
  })

  test('a clean exit after a held result flushes pending messages even without idle', async () => {
    const { id, ctx, managed, feed } = await replay('claude-code')
    const sent: string[] = []
    ctx.followUpIssue = async (_, prompt) => {
      sent.push(prompt)
      return { executionId: 'replacement' }
    }
    await insertPendingMessage(id, 'on exit')
    await feed(claudeState('running'), init, result)
    expect(managed.settleHeldAt).toBeDefined()
    monitorCompletion(ctx, managed.executionId, id, 'claude-code', false)
    await waitFor(async () => sent.length > 0, 1000)
    expect(sent).toEqual(['on exit'])
    expect(managed.settleHeldAt).toBeUndefined()
    expect(managed.settleTimer).toBeUndefined()
    expect((await statusOf(id))?.statusId).toBe('working')
  })

  test('Antigravity active steps refresh liveness without writing progress logs', async () => {
    const { managed, entries, feed } = await replay('antigravity')
    const stale = new Date(0)

    for (const step_type of ['agent_response', 'tool']) {
      managed.lastActivityAt = stale
      managed.stallDetectedAt = stale
      managed.stallProbeAt = stale
      await feed({
        event: 'step_update',
        step_update: { step_index: 2, step_type, state: 'ACTIVE', text_delta: 'partial' },
      })
      expect(managed.lastActivityAt.getTime()).toBeGreaterThan(stale.getTime())
      expect(managed.stallDetectedAt).toBeUndefined()
      expect(managed.stallProbeAt).toBeUndefined()
      expect(entries).toEqual([])
    }
  })

  test('Antigravity sends a queued follow-up only after the CLI exits', async () => {
    const { id, ctx, managed, feed, checkRunning } = await replay('antigravity')
    managed.process.settleOnExit = true
    const sent: string[] = []
    ctx.followUpIssue = async (_, prompt) => {
      sent.push(prompt)
      return { executionId: 'replacement' }
    }
    await insertPendingMessage(id, 'send after exit')
    await feed({ event: 'result', result: { status: 'SUCCESS', response: 'done' } })
    await checkRunning()
    expect(sent).toEqual([])

    monitorCompletion(ctx, managed.executionId, id, 'antigravity', false)
    await waitFor(async () => sent.length > 0, 1000)
    expect(sent).toEqual(['send after exit'])
    expect((await statusOf(id))?.statusId).toBe('working')
  })

  test('replacing a process cancels its pending review even before the next process registers', async () => {
    const { ctx, id, managed, feed } = await replay('codex')
    ctx.pm.terminateGroup = async (_, callback) => {
      callback?.({ meta: managed, id: managed.executionId } as any)
    }
    await feed({ method: 'turn/completed', params: { turn: { id: 'a', status: 'completed' } } })
    await waitFor(async () => !!managed.settleTimer, 1000)
    await killExistingSubprocessForIssue(ctx, id)
    monitorCompletion(ctx, managed.executionId, id, 'codex', false)
    await Bun.sleep(10)
    expect(managed.settleTimer).toBeUndefined()
    expect((await statusOf(id))?.statusId).toBe('working')
  })

  test('a continuation respects manual changes to the board', async () => {
    const { id, feed, finish } = await replay('claude-code')
    await feed(init, result)
    await finish()
    await db.update(issuesTable).set({ statusId: 'done' }).where(eq(issuesTable.id, id))
    await feed(claudeState('running'), init)
    expect(await statusOf(id)).toEqual({ statusId: 'done', sessionStatus: 'running' })
  })

  test('a previous idle cannot finish a just-dispatched prompt', async () => {
    const { managed, feed, checkRunning, finish } = await replay('claude-code')
    const sent: string[] = []
    managed.process.protocolHandler = {
      sendUserMessage: (text) => {
        sent.push(text)
      },
      interrupt() {},
      close() {},
    }
    managed.pendingInputs.push({ prompt: 'next', busyAction: 'queue' })
    await feed(init, result, claudeState('idle'), claudeState('idle'))
    expect(sent).toEqual(['next'])
    await checkRunning()
    await feed(claudeState('running'), init, claudeState('idle'))
    await checkRunning()
    await feed(result)
    await finish()
  })

  test('only main Claude signals can trigger settlement or a failure', async () => {
    const { id, managed, feed, checkRunning, finish } = await replay('claude-code')
    const failure = { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['API error'] }
    await feed(claudeState('requires_action'), init, { ...failure, parent_tool_use_id: 'tool' }, { ...failure, num_turns: 0, origin: { kind: 'task-notification' } }, { ...claudeState('idle'), parent_tool_use_id: 'tool' })
    await checkRunning()
    expect(managed.idleFallbackTimer).toBeUndefined()
    expect(managed.logicalFailure).toBe(false)
    await feed(claudeState('running'), failure, claudeState('idle'))
    await finish()
    expect((await statusOf(id))?.sessionStatus).toBe('failed')
  })

  test('Claude can recover from a missing result after running then idle', async () => {
    const { managed, feed, finish } = await replay('claude-code')
    await feed(claudeState('running'), init, claudeState('idle'))
    await waitFor(async () => !!managed.settleTimer, 4500)
    await finish()
  }, 7000)

  test('a late live background snapshot prevents settlement until it drains', async () => {
    const { managed, feed, checkRunning, finish } = await replay('claude-code')
    await feed(init, result, tasks('bg'))
    await checkRunning()
    await feed(tasks(), init)
    expect(managed.bgDrainTimer).toBeUndefined()
    await feed(result)
    await finish()
  })

  test('Codex active and automatic turn starts cancel review before and after the grace window', async () => {
    const { feed, checkRunning, finish } = await replay('codex')
    const start = (id: string) => ({ method: 'turn/started', params: { threadId: 't', turn: { id, status: 'inProgress' } } })
    const end = (id: string) => ({ method: 'turn/completed', params: { threadId: 't', turn: { id, status: 'completed' } } })
    const active = { method: 'thread/status/changed', params: { threadId: 't', status: { type: 'active', activeFlags: ['waitingOnUserInput'] } } }
    await feed(start('a'), end('a'), start('b'))
    await checkRunning()
    await feed(end('b'))
    await finish()
    await feed(active)
    await checkRunning()
    await feed(start('c'), { method: 'thread/status/changed', params: { threadId: 't', status: { type: 'idle' } } })
    await checkRunning()
    await feed(end('c'))
    await finish()
  })

  test('a stale settlement cannot move the board or emit done after reactivation', async () => {
    const { ctx, id, managed, checkRunning } = await replay('codex')
    const done: string[] = []
    const off = appEvents.on('done', (event) => {
      if (event.issueId === id) done.push(event.finalStatus)
    })
    try {
      handleTurnCompleted(ctx, id, managed.executionId)
      await waitFor(async () => !!managed.settleTimer, 1000)
      flushSettleTimer(ctx, managed)
      handleTurnRestarted(ctx, id, managed.executionId)
      await Bun.sleep(10)
      await checkRunning()
      expect(done).toEqual([])
    } finally {
      off()
    }
  })

  test('the previous turn cannot arm a timer after another turn started', async () => {
    const { ctx, id, managed } = await replay('codex')
    handleTurnCompleted(ctx, id, managed.executionId)
    dispatch(managed, { type: 'START_TURN' })
    await Bun.sleep(10)
    expect(managed.settleTimer).toBeUndefined()
  })
})
