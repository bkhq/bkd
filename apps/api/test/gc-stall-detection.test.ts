import { afterAll, afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { CodexProtocolHandler } from '@/engines/executors/codex'
import { toSpawnedProtocolHandler } from '@/engines/executors/codex/executor'
import {
  IDLE_TIMEOUT_MS,
  KEEPALIVE_STALL_TIMEOUT_MS,
  STALL_INTERRUPT_GRACE_MS,
  STALL_LIVENESS_GRACE_MS,
  STREAM_STALL_TIMEOUT_MS,
} from '@/engines/issue/constants'
import type { EngineContext } from '@/engines/issue/context'
import * as diagnostic from '@/engines/issue/diagnostic'
import { gcSweep } from '@/engines/issue/gc'
import type { ManagedProcess } from '@/engines/issue/types'
import { appEvents } from '@/events'

// Keep fake issue IDs out of the global persistence pipeline. Replacing the
// entire module can cause Bun to reload consumers that register cron actions.
const mockEmitDiagnosticLog = spyOn(diagnostic, 'emitDiagnosticLog').mockImplementation(() => {})
afterAll(() => mockEmitDiagnosticLog.mockRestore())

/**
 * GC sweep stall detection tests — verifies:
 * 1. Three-tier stall detection: detect → wait for CLI retry → interrupt → kill
 * 2. Active processes with recent output are NOT killed
 * 3. Idle processes are killed after IDLE_TIMEOUT_MS (existing behavior)
 * 4. Stall state is cleared when activity resumes
 * 5. Dead processes are terminated immediately
 */

test('idle timeout is configured to 30 minutes', () => {
  expect(IDLE_TIMEOUT_MS).toBe(30 * 60 * 1000)
})

// ---------- Mock helpers ----------

function makeManagedProcess(
  overrides: Partial<ManagedProcess> & { issueId: string, executionId: string },
): ManagedProcess {
  return {
    engineType: 'grok',
    process: {
      subprocess: { pid: process.pid },
    } as unknown as ManagedProcess['process'],
    state: 'running',
    startedAt: new Date(),
    logs: { toArray: () => [] } as unknown as ManagedProcess['logs'],
    retryCount: 0,
    turnInFlight: true,
    queueCancelRequested: false,
    logicalFailure: false,
    turnSettled: false,
    keepAlive: false,
    lastActivityAt: new Date(),
    slashCommands: [],
    agents: [],
    plugins: [],
    pendingInputs: [],
    backgroundTasks: new Set<string>(),
    autoMovedToReview: false,
    ...overrides,
  }
}

interface MockEntry {
  id: string
  meta: ManagedProcess
}

function makeContext(entries: MockEntry[]): {
  ctx: EngineContext
  forceKillCalls: string[]
} {
  const forceKillCalls: string[] = []

  const ctx = {
    pm: {
      has: (id: string) => entries.some(e => e.id === id),
      get: (id: string) => entries.find(e => e.id === id),
      getActive: () => entries,
      forceKill: mock((id: string) => {
        forceKillCalls.push(id)
      }),
      markCompleted: mock(() => {}),
      markFailed: mock(() => {}),
      size: () => entries.length,
      activeCount: () => entries.length,
    },
    entryCounters: new Map<string, number>(),
    turnIndexes: new Map<string, number>(),
    userMessageIds: new Map<string, string>(),
    lastErrors: new Map<string, string>(),
    issueOpLocks: new Map<string, Promise<void>>(),
    lockDepth: new Map<string, number>(),
    followUpIssue: null,
  } as unknown as EngineContext

  return { ctx, forceKillCalls }
}

// ---------- Tests ----------

describe('gcSweep — stream stall detection', () => {
  afterEach(() => {
    mockEmitDiagnosticLog.mockClear()
  })

  test('a long quiet Claude turn never receives an interrupt probe', () => {
    const interrupt = mock(() => {})
    const managed = makeManagedProcess({
      engineType: 'claude-code',
      issueId: 'issue-claude',
      executionId: 'exec-claude',
      lastActivityAt: new Date(Date.now() - 12 * 60_000),
      stallDetectedAt: new Date(Date.now() - 8 * 60_000),
      process: {
        subprocess: { pid: process.pid },
        protocolHandler: { interrupt },
      } as unknown as ManagedProcess['process'],
    })
    const { ctx, forceKillCalls } = makeContext([{ id: managed.executionId, meta: managed }])
    gcSweep(ctx)
    expect(interrupt).not.toHaveBeenCalled()
    expect(forceKillCalls).toEqual([])
    managed.lastActivityAt = new Date(Date.now() - KEEPALIVE_STALL_TIMEOUT_MS - 1)
    gcSweep(ctx)
    expect(forceKillCalls).toEqual([managed.executionId])
    expect(ctx.pm.markFailed).toHaveBeenCalledWith(managed.executionId)
  })

  test('Claude liveness checks still recover a dead process', () => {
    const managed = makeManagedProcess({
      engineType: 'claude-code',
      issueId: 'issue-claude-dead',
      executionId: 'exec-claude-dead',
      lastActivityAt: new Date(Date.now() - STREAM_STALL_TIMEOUT_MS - 1000),
      process: { subprocess: { isAlive: () => false } } as unknown as ManagedProcess['process'],
    })
    const { ctx, forceKillCalls } = makeContext([{ id: managed.executionId, meta: managed }])
    gcSweep(ctx)
    expect(forceKillCalls).toEqual([managed.executionId])
    expect(ctx.pm.markFailed).toHaveBeenCalledWith(managed.executionId)
  })

  test('reaping an already settled session never sends another done', async () => {
    const managed = makeManagedProcess({
      engineType: 'claude-code',
      issueId: 'issue-idle-settled',
      executionId: 'exec-idle-settled',
      turnInFlight: false,
      turnSettled: true,
      lastIdleAt: new Date(Date.now() - IDLE_TIMEOUT_MS - 1000),
    })
    const { ctx, forceKillCalls } = makeContext([{ id: managed.executionId, meta: managed }])
    const done = mock(() => {})
    const off = appEvents.on('done', (event) => {
      if (event.issueId === managed.issueId) done()
    })
    try {
      gcSweep(ctx)
      await Bun.sleep(10)
      expect(forceKillCalls).toEqual([managed.executionId])
      expect(done).not.toHaveBeenCalled()
    } finally {
      off()
    }
  })

  test('Tier 1: detects stall and sets stallDetectedAt (non-destructive)', () => {
    const stalledAt = new Date(Date.now() - STREAM_STALL_TIMEOUT_MS - 60_000)
    const managed = makeManagedProcess({
      issueId: 'issue-1',
      executionId: 'exec-1',
      turnInFlight: true,
      lastActivityAt: stalledAt,
    })
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-1', meta: managed }])

    gcSweep(ctx)

    // Should NOT be killed — only detected
    expect(forceKillCalls).not.toContain('exec-1')
    // stallDetectedAt should be set, stallProbeAt should NOT
    expect(managed.stallDetectedAt).toBeDefined()
    expect(managed.stallProbeAt).toBeUndefined()
    // Diagnostic log emitted for stall detection
    expect(mockEmitDiagnosticLog).toHaveBeenCalledWith(
      'issue-1',
      'exec-1',
      expect.stringContaining('stall detected'),
      expect.objectContaining({ event: 'stall_detected' }),
    )
  })

  test('Tier 2: sends interrupt after liveness grace period', () => {
    const stalledAt = new Date(
      Date.now() - STREAM_STALL_TIMEOUT_MS - STALL_LIVENESS_GRACE_MS - 60_000,
    )
    const detectedAt = new Date(Date.now() - STALL_LIVENESS_GRACE_MS - 60_000)
    const interruptMock = mock(() => {})
    const managed = makeManagedProcess({
      issueId: 'issue-1',
      executionId: 'exec-1',
      turnInFlight: true,
      lastActivityAt: stalledAt,
      stallDetectedAt: detectedAt,
      process: {
        subprocess: { pid: process.pid },
        protocolHandler: { interrupt: interruptMock },
      } as unknown as ManagedProcess['process'],
    })
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-1', meta: managed }])

    gcSweep(ctx)

    // Should NOT be killed yet — interrupt probe sent
    expect(forceKillCalls).not.toContain('exec-1')
    expect(managed.stallProbeAt).toBeDefined()
    expect(interruptMock).toHaveBeenCalled()
    // Diagnostic log emitted for interrupt probe
    expect(mockEmitDiagnosticLog).toHaveBeenCalledWith(
      'issue-1',
      'exec-1',
      expect.stringContaining('interrupt probe'),
      expect.objectContaining({ event: 'stall_probe' }),
    )
  })

  test('Tier 3: kills process if no response after interrupt grace period', () => {
    const stalledAt = new Date(
      Date.now() -
      STREAM_STALL_TIMEOUT_MS -
      STALL_LIVENESS_GRACE_MS -
      STALL_INTERRUPT_GRACE_MS -
      60_000,
    )
    const detectedAt = new Date(
      Date.now() - STALL_LIVENESS_GRACE_MS - STALL_INTERRUPT_GRACE_MS - 60_000,
    )
    const probeAt = new Date(Date.now() - STALL_INTERRUPT_GRACE_MS - 60_000)
    const managed = makeManagedProcess({
      issueId: 'issue-1',
      executionId: 'exec-1',
      turnInFlight: true,
      lastActivityAt: stalledAt,
      stallDetectedAt: detectedAt,
      stallProbeAt: probeAt,
    })
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-1', meta: managed }])

    gcSweep(ctx)

    expect(forceKillCalls).toContain('exec-1')
    // Diagnostic log emitted for force kill
    expect(mockEmitDiagnosticLog).toHaveBeenCalledWith(
      'issue-1',
      'exec-1',
      expect.stringContaining('force kill'),
      expect.objectContaining({ event: 'stall_force_kill' }),
    )
  })

  test('Tier 1: immediately kills dead process', () => {
    const stalledAt = new Date(Date.now() - STREAM_STALL_TIMEOUT_MS - 60_000)
    const managed = makeManagedProcess({
      issueId: 'issue-dead',
      executionId: 'exec-dead',
      turnInFlight: true,
      lastActivityAt: stalledAt,
      // Use a PID that doesn't exist
      process: {
        subprocess: { pid: 999999999 },
      } as unknown as ManagedProcess['process'],
    })
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-dead', meta: managed }])

    gcSweep(ctx)

    // Dead process should be terminated immediately at Tier 1
    expect(forceKillCalls).toContain('exec-dead')
    // Diagnostic log emitted for dead process detection
    expect(mockEmitDiagnosticLog).toHaveBeenCalledWith(
      'issue-dead',
      'exec-dead',
      expect.stringContaining('process already dead'),
      expect.objectContaining({ event: 'stall_process_dead' }),
    )
  })

  test('does NOT kill process with recent stream activity', () => {
    const recentActivity = new Date(Date.now() - 30_000) // 30 seconds ago
    const managed = makeManagedProcess({
      issueId: 'issue-2',
      executionId: 'exec-2',
      turnInFlight: true,
      lastActivityAt: recentActivity,
    })
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-2', meta: managed }])

    gcSweep(ctx)

    expect(forceKillCalls).not.toContain('exec-2')
    expect(mockEmitDiagnosticLog).not.toHaveBeenCalled()
  })

  test('does NOT detect stall at exactly STREAM_STALL_TIMEOUT_MS (boundary)', () => {
    // Activity exactly at timeout boundary — should NOT be detected (must be strictly past)
    const atBoundary = new Date(Date.now() - STREAM_STALL_TIMEOUT_MS + 1000)
    const managed = makeManagedProcess({
      issueId: 'issue-3',
      executionId: 'exec-3',
      turnInFlight: true,
      lastActivityAt: atBoundary,
    })
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-3', meta: managed }])

    gcSweep(ctx)

    expect(forceKillCalls).not.toContain('exec-3')
    expect(managed.stallDetectedAt).toBeUndefined()
    expect(mockEmitDiagnosticLog).not.toHaveBeenCalled()
  })

  test('kills idle process after IDLE_TIMEOUT_MS (existing behavior)', () => {
    const idleAt = new Date(Date.now() - IDLE_TIMEOUT_MS - 60_000) // past idle timeout
    const managed = makeManagedProcess({
      issueId: 'issue-4',
      executionId: 'exec-4',
      turnInFlight: false,
      lastIdleAt: idleAt,
      lastActivityAt: idleAt,
    })
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-4', meta: managed }])

    gcSweep(ctx)

    expect(forceKillCalls).toContain('exec-4')
    // Idle timeout does not emit diagnostic logs
    expect(mockEmitDiagnosticLog).not.toHaveBeenCalled()
  })

  test('does NOT kill idle process within IDLE_TIMEOUT_MS', () => {
    const recentIdle = new Date(Date.now() - 4 * 60_000) // within idle timeout
    const managed = makeManagedProcess({
      issueId: 'issue-5',
      executionId: 'exec-5',
      turnInFlight: false,
      lastIdleAt: recentIdle,
      lastActivityAt: recentIdle,
    })
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-5', meta: managed }])

    gcSweep(ctx)

    expect(forceKillCalls).not.toContain('exec-5')
  })

  test('keepAlive prevents idle timeout termination', () => {
    const idleAt = new Date(Date.now() - IDLE_TIMEOUT_MS - 60_000) // past idle timeout
    const managed = makeManagedProcess({
      issueId: 'issue-ka',
      executionId: 'exec-ka',
      turnInFlight: false,
      keepAlive: true,
      lastIdleAt: idleAt,
      lastActivityAt: idleAt,
    })
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-ka', meta: managed }])

    gcSweep(ctx)

    expect(forceKillCalls).not.toContain('exec-ka')
    expect(mockEmitDiagnosticLog).not.toHaveBeenCalled()
  })

  test('handles multiple processes — detects stalled, skips active and idle', () => {
    const stalledManaged = makeManagedProcess({
      issueId: 'issue-stalled',
      executionId: 'exec-stalled',
      turnInFlight: true,
      lastActivityAt: new Date(Date.now() - STREAM_STALL_TIMEOUT_MS - 120_000),
    })
    const activeManaged = makeManagedProcess({
      issueId: 'issue-active',
      executionId: 'exec-active',
      turnInFlight: true,
      lastActivityAt: new Date(), // just now
    })
    const idleManaged = makeManagedProcess({
      issueId: 'issue-idle',
      executionId: 'exec-idle',
      turnInFlight: false,
      lastIdleAt: new Date(Date.now() - 5 * 60_000),
      lastActivityAt: new Date(Date.now() - 5 * 60_000),
    })
    const { ctx, forceKillCalls } = makeContext([
      { id: 'exec-stalled', meta: stalledManaged },
      { id: 'exec-active', meta: activeManaged },
      { id: 'exec-idle', meta: idleManaged },
    ])

    gcSweep(ctx)

    // Tier 1: stalled is detected, not killed
    expect(forceKillCalls).not.toContain('exec-stalled')
    expect(stalledManaged.stallDetectedAt).toBeDefined()
    expect(stalledManaged.stallProbeAt).toBeUndefined()
    // Others untouched
    expect(forceKillCalls).not.toContain('exec-active')
    expect(forceKillCalls).not.toContain('exec-idle')
    // Only the stalled process emits a diagnostic
    expect(mockEmitDiagnosticLog).toHaveBeenCalledTimes(1)
    expect(mockEmitDiagnosticLog).toHaveBeenCalledWith(
      'issue-stalled',
      'exec-stalled',
      expect.stringContaining('stall detected'),
      expect.objectContaining({ event: 'stall_detected' }),
    )
  })

  test('handles multiple processes — kills stalled after full escalation, skips others', () => {
    const stalledManaged = makeManagedProcess({
      issueId: 'issue-stalled',
      executionId: 'exec-stalled',
      turnInFlight: true,
      lastActivityAt: new Date(
        Date.now() -
        STREAM_STALL_TIMEOUT_MS -
        STALL_LIVENESS_GRACE_MS -
        STALL_INTERRUPT_GRACE_MS -
        120_000,
      ),
      stallDetectedAt: new Date(
        Date.now() - STALL_LIVENESS_GRACE_MS - STALL_INTERRUPT_GRACE_MS - 120_000,
      ),
      stallProbeAt: new Date(Date.now() - STALL_INTERRUPT_GRACE_MS - 120_000),
    })
    const activeManaged = makeManagedProcess({
      issueId: 'issue-active',
      executionId: 'exec-active',
      turnInFlight: true,
      lastActivityAt: new Date(), // just now
    })
    const idleManaged = makeManagedProcess({
      issueId: 'issue-idle',
      executionId: 'exec-idle',
      turnInFlight: false,
      lastIdleAt: new Date(Date.now() - 5 * 60_000),
      lastActivityAt: new Date(Date.now() - 5 * 60_000),
    })
    const { ctx, forceKillCalls } = makeContext([
      { id: 'exec-stalled', meta: stalledManaged },
      { id: 'exec-active', meta: activeManaged },
      { id: 'exec-idle', meta: idleManaged },
    ])

    gcSweep(ctx)

    // Tier 3: stalled is killed after full escalation
    expect(forceKillCalls).toContain('exec-stalled')
    expect(forceKillCalls).not.toContain('exec-active')
    expect(forceKillCalls).not.toContain('exec-idle')
    // Only the stalled process emits a diagnostic
    expect(mockEmitDiagnosticLog).toHaveBeenCalledTimes(1)
    expect(mockEmitDiagnosticLog).toHaveBeenCalledWith(
      'issue-stalled',
      'exec-stalled',
      expect.stringContaining('force kill'),
      expect.objectContaining({ event: 'stall_force_kill' }),
    )
  })

  test('SDK-backed process (pid undefined, isAlive=true) is detected, not killed', () => {
    // Reproduces Codex review P1: handles without a pid were force-killed at
    // Tier 1 because isProcessAlive(undefined) returned false. With the
    // ProcessHandle.isAlive fallback, a live SDK query should only advance to
    // stall detection, not straight to termination.
    const stalledAt = new Date(Date.now() - STREAM_STALL_TIMEOUT_MS - 60_000)
    const managed = makeManagedProcess({
      issueId: 'issue-sdk-alive',
      executionId: 'exec-sdk-alive',
      turnInFlight: true,
      lastActivityAt: stalledAt,
      process: {
        subprocess: { pid: undefined, isAlive: () => true },
      } as unknown as ManagedProcess['process'],
    })
    const { ctx, forceKillCalls } = makeContext([
      { id: 'exec-sdk-alive', meta: managed },
    ])

    gcSweep(ctx)

    expect(forceKillCalls).not.toContain('exec-sdk-alive')
    expect(managed.stallDetectedAt).toBeDefined()
    expect(mockEmitDiagnosticLog).toHaveBeenCalledWith(
      'issue-sdk-alive',
      'exec-sdk-alive',
      expect.stringContaining('stall detected'),
      expect.objectContaining({ event: 'stall_detected' }),
    )
  })

  test('SDK-backed process (pid undefined, isAlive=false) is terminated at Tier 1', () => {
    const stalledAt = new Date(Date.now() - STREAM_STALL_TIMEOUT_MS - 60_000)
    const managed = makeManagedProcess({
      issueId: 'issue-sdk-dead',
      executionId: 'exec-sdk-dead',
      turnInFlight: true,
      lastActivityAt: stalledAt,
      process: {
        subprocess: { pid: undefined, isAlive: () => false },
      } as unknown as ManagedProcess['process'],
    })
    const { ctx, forceKillCalls } = makeContext([
      { id: 'exec-sdk-dead', meta: managed },
    ])

    gcSweep(ctx)

    expect(forceKillCalls).toContain('exec-sdk-dead')
    expect(mockEmitDiagnosticLog).toHaveBeenCalledWith(
      'issue-sdk-dead',
      'exec-sdk-dead',
      expect.stringContaining('process already dead'),
      expect.objectContaining({ event: 'stall_process_dead' }),
    )
  })

  test('does NOT detect or kill process within stall timeout', () => {
    const managed = makeManagedProcess({
      issueId: 'issue-recovered',
      executionId: 'exec-recovered',
      turnInFlight: true,
      lastActivityAt: new Date(Date.now() - 60_000), // 1 min ago — within threshold
    })
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-recovered', meta: managed }])

    gcSweep(ctx)

    expect(forceKillCalls).not.toContain('exec-recovered')
    expect(managed.stallDetectedAt).toBeUndefined()
    expect(managed.stallProbeAt).toBeUndefined()
    expect(mockEmitDiagnosticLog).not.toHaveBeenCalled()
  })
})

describe('gcSweep — codex turn without displayable output', () => {
  afterEach(() => {
    mockEmitDiagnosticLog.mockClear()
  })

  /**
   * Build a codex ManagedProcess whose protocol handler is wired the way
   * register() wires it: onActivity refreshes lastActivityAt and clears stall
   * state. The process starts past the liveness grace, so without fresh
   * activity the next sweep would interrupt it.
   */
  function makeCodexProcess(pid: number) {
    const encoder = new TextEncoder()
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const stdout = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c
      },
    })
    const stdin = { write() {}, flush() {}, end() {} } as unknown as import('bun').FileSink
    const handler = new CodexProtocolHandler(stdin, stdout, 5000)
    const interruptMock = mock(() => {})
    const wrapper = toSpawnedProtocolHandler(handler, 'issue-codex')
    wrapper.interrupt = interruptMock

    const managed = makeManagedProcess({
      issueId: 'issue-codex',
      executionId: 'exec-codex',
      engineType: 'codex',
      turnInFlight: true,
      lastActivityAt: new Date(Date.now() - STREAM_STALL_TIMEOUT_MS - STALL_LIVENESS_GRACE_MS - 60_000),
      stallDetectedAt: new Date(Date.now() - STALL_LIVENESS_GRACE_MS - 60_000),
      process: {
        subprocess: { pid },
        protocolHandler: wrapper,
      } as unknown as ManagedProcess['process'],
    })
    wrapper.onActivity = () => {
      managed.lastActivityAt = new Date()
      managed.stallDetectedAt = undefined
      managed.stallProbeAt = undefined
    }

    return {
      managed,
      handler,
      interruptMock,
      push: (line: string) => controller.enqueue(encoder.encode(`${line}\n`)),
    }
  }

  const tick = () => new Promise(r => setTimeout(r, 30))

  // Silent live turns get a liveness check and a long cap.
  test('a silent live Codex turn is never sent an interrupt probe', () => {
    const { managed, handler, interruptMock } = makeCodexProcess(process.pid)
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-codex', meta: managed }])

    gcSweep(ctx)

    expect(interruptMock).not.toHaveBeenCalled()
    expect(managed.stallProbeAt).toBeUndefined()
    expect(forceKillCalls).not.toContain('exec-codex')
    handler.close()
  })

  test('a silent live Codex turn is killed only after the long cap', () => {
    const { managed, handler, interruptMock } = makeCodexProcess(process.pid)
    managed.lastActivityAt = new Date(Date.now() - KEEPALIVE_STALL_TIMEOUT_MS - 60_000)
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-codex', meta: managed }])

    gcSweep(ctx)

    expect(interruptMock).not.toHaveBeenCalled()
    expect(forceKillCalls).toContain('exec-codex')
    expect(ctx.pm.markFailed).toHaveBeenCalledWith('exec-codex')
    handler.close()
  })

  test('a dead Codex process is terminated at the first silence check', () => {
    const { managed, handler, interruptMock } = makeCodexProcess(999_999_999)
    managed.lastActivityAt = new Date(Date.now() - STREAM_STALL_TIMEOUT_MS - 1_000)
    managed.stallDetectedAt = undefined
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-codex', meta: managed }])

    gcSweep(ctx)

    expect(interruptMock).not.toHaveBeenCalled()
    expect(forceKillCalls).toContain('exec-codex')
    handler.close()
  })

  test('content-free output keeps a live turn from being interrupted', async () => {
    const { managed, handler, interruptMock, push } = makeCodexProcess(process.pid)
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-codex', meta: managed }])

    push(JSON.stringify({
      method: 'item/completed',
      params: { item: { type: 'reasoning', id: 'r1', summary: [], content: [] } },
    }))
    await tick()
    gcSweep(ctx)

    expect(interruptMock).not.toHaveBeenCalled()
    expect(forceKillCalls).not.toContain('exec-codex')
    expect(managed.stallDetectedAt).toBeUndefined()
    handler.close()
  })

  test('a dead codex process with no output is still terminated', () => {
    const { managed, handler } = makeCodexProcess(999999999)
    managed.stallDetectedAt = undefined
    const { ctx, forceKillCalls } = makeContext([{ id: 'exec-codex', meta: managed }])

    gcSweep(ctx)

    expect(forceKillCalls).toContain('exec-codex')
    handler.close()
  })
})
