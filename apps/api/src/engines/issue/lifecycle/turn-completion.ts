import { relocatePendingForProcessing, restorePendingVisibility } from '@/db/pending-messages'
import {
  autoMoveToReview,
  getIssueWithSession,
  revertAutoReview,
  updateIssueSession,
} from '@/engines/engine-store'
import { BG_TASK_DRAIN_GRACE_MS } from '@/engines/issue/constants'
import type { EngineContext } from '@/engines/issue/context'
import { emitIssueSettled, emitStateChange } from '@/engines/issue/events'
import { isSuperseded } from '@/engines/issue/process/state'
import { dispatch } from '@/engines/issue/state'
import type { TurnStreamHooks } from '@/engines/issue/streams/consumer'
import type { ManagedProcess } from '@/engines/issue/types'
import { sendInputToRunningProcess } from '@/engines/issue/user-message'
import { emitIssueLogRemoved } from '@/events/issue-events'
import { logger } from '@/logger'

// Grace period before moving a conversational issue to 'review' after a turn
// completes. If the user sends a follow-up within this window, the
// START_TURN dispatch clears the settle timer and the issue stays in 'working'.
const SETTLE_GRACE_MS = 3_000

type Settlement = NonNullable<ManagedProcess['settlement']>

function isCurrent(ctx: EngineContext, managed: ManagedProcess, settlement: Settlement): boolean {
  return managed.settlement === settlement && managed.state !== 'cancelled'
    && !isSuperseded(ctx, managed)
}

// ---------- Turn completion ----------

export function handleTurnCompleted(
  ctx: EngineContext,
  issueId: string,
  executionId: string,
  queuedTurnCount = 0,
): void {
  const managed = ctx.pm.get(executionId)?.meta
  if (!managed || managed.state !== 'running' || !managed.turnInFlight) return
  if (isSuperseded(ctx, managed)) return
  // The exit monitor delivers queued input on a replacement process.
  if (managed.exitCode !== undefined && managed.pendingInputs.length) return
  if (managed.idleFallbackTimer) {
    clearTimeout(managed.idleFallbackTimer)
    managed.idleFallbackTimer = undefined
  }

  if (!managed.lastInterruptAt && managed.exitCode === undefined) {
    // The CLI already owns the next input. Keep BKD's queue for a later idle.
    if (queuedTurnCount > 0) {
      dispatch(managed, { type: 'START_TURN' })
      return
    }

    // Claude may emit a result before idle, and idle before a task drains.
    // Wait for both when present. Older CLIs only report the result.
    if (managed.backgroundTasks.size > 0 || managed.claudeState === 'running' || managed.claudeState === 'requires_action') {
      managed.settleHeldAt ??= new Date()
      return
    }
  }

  dispatch(managed, { type: 'TURN_COMPLETED' })
  logger.debug(
    { issueId, executionId, queued: managed.pendingInputs.length },
    'issue_turn_completed',
  )

  if (managed.pendingInputs.length > 0) {
    void flushQueuedInputs(ctx, issueId, managed)
    return
  }

  // No queued inputs — the AI turn is done and the process is idle.
  // For conversational engines the subprocess stays alive, so monitorCompletion
  // (which awaits subprocess.exited) will not fire yet.
  //
  // IMPORTANT: Do NOT change managed.state here. The subprocess is still alive
  // and can receive follow-up input. Keeping state as 'running' ensures
  // getActiveProcessForIssue() can find it, preventing duplicate process spawns.
  // The turnSettled flag tells monitorCompletion() to just clean up on exit.

  // Track when the process became idle for idle timeout cleanup
  managed.lastIdleAt = new Date()

  const settlement: Settlement = { finalStatus: managed.logicalFailure ? 'failed' : 'completed' }
  managed.settlement = settlement
  const { finalStatus } = settlement
  emitStateChange(issueId, executionId, finalStatus)

  // Phase 1: Immediately update sessionStatus + handle session errors + pending
  // DB messages. The statusId change (working → review) and the frontend
  // settlement event are deferred to Phase 2 so that follow-ups sent within
  // SETTLE_GRACE_MS keep the issue in 'working'.
  void (async () => {
    try {
      // Detect session ID error: the CLI couldn't find the session
      // (e.g. "No conversation found with session ID: xxx" after project
      // directory change).  Only reset externalSessionId when the error
      // specifically mentions the session, so other failures (API errors,
      // network issues, etc.) don't clear a valid session.
      const hasAssistantOutput = managed.logs
        .toArray()
        .some(l => l.entryType === 'assistant-message')
      const reason = (managed.logicalFailureReason ?? '').toLowerCase()
      const isSessionError =
        finalStatus === 'failed' &&
        !hasAssistantOutput &&
        (reason.includes('no conversation found') || reason.includes('session'))
      if (isSessionError) {
        logger.warn(
          { issueId, executionId, reason: managed.logicalFailureReason },
          'session_id_error_resetting_session',
        )
        await updateIssueSession(issueId, {
          sessionStatus: finalStatus,
          externalSessionId: null,
        })
      } else {
        await updateIssueSession(issueId, { sessionStatus: finalStatus })
      }

      // Check for pending DB messages before moving to review.
      // If the user sent messages while the engine was busy, they were queued
      // as pending in the DB. Relocate: hide old pending row, let follow-up
      // create a new entry at the current position in the conversation.
      if (!isCurrent(ctx, managed, settlement)) return
      const relocated = await relocatePendingForProcessing(issueId)
      if (!isCurrent(ctx, managed, settlement)) {
        if (relocated) restorePendingVisibility(relocated.oldIds)
        return
      }
      if (relocated) {
        logger.info(
          { issueId, executionId, oldPendingIds: relocated.oldIds, mergedCount: relocated.oldIds.length },
          'auto_flush_pending_after_turn',
        )
        try {
          const issue = await getIssueWithSession(issueId)
          if (!isCurrent(ctx, managed, settlement)) {
            restorePendingVisibility(relocated.oldIds)
            return
          }
          await ctx.followUpIssue?.(
            issueId,
            relocated.prompt,
            issue?.model ?? undefined,
            undefined, // permissionMode
            undefined, // busyAction
            relocated.displayPrompt,
            relocated.metadata,
          )
          // Notify frontend to remove the old pending entries
          emitIssueLogRemoved(issueId, relocated.oldIds)
          logger.debug({ issueId, executionId }, 'turn_deferred_to_followup')
          return
        } catch (flushErr) {
          logger.error({ issueId, err: flushErr }, 'auto_flush_pending_failed')
          restorePendingVisibility(relocated.oldIds)
          // Fall through to normal review flow
        }
      }

      if (!isCurrent(ctx, managed, settlement)) return
      if (managed.exitCode !== undefined) {
        await settleAfterGrace(ctx, managed, settlement)
      } else {
        managed.settleTimer = setTimeout(() => {
          if (managed.settlement !== settlement) return
          managed.settleTimer = undefined
          void settleAfterGrace(ctx, managed, settlement)
        }, SETTLE_GRACE_MS)
      }
    } catch (error) {
      if (!isCurrent(ctx, managed, settlement)) return
      logger.error({ issueId, executionId, error }, 'issue_turn_settle_failed')
      // If the write failed, keep the frontend from waiting indefinitely.
      try {
        const freshIssue = await getIssueWithSession(issueId)
        const status = freshIssue?.sessionFields.sessionStatus
        if (!isCurrent(ctx, managed, settlement) || (status !== finalStatus && status !== 'running' && status !== 'pending')) return
        await updateIssueSession(issueId, { sessionStatus: finalStatus })
      } catch (innerErr) {
        logger.error({ issueId, executionId, err: innerErr }, 'issue_turn_settle_catch_db_failed')
      }
      if (isCurrent(ctx, managed, settlement)) emitIssueSettled(issueId, executionId, finalStatus)
    }
  })()
}

// Revalidate after every await. Another turn can start and finish on the
// same process while a previous callback is reading the session.
async function settleAfterGrace(
  ctx: EngineContext,
  managed: ManagedProcess,
  settlement: Settlement,
): Promise<void> {
  const { issueId, executionId } = managed
  const { finalStatus } = settlement
  try {
    const issue = await getIssueWithSession(issueId)
    if (!isCurrent(ctx, managed, settlement) || issue?.sessionFields.sessionStatus !== finalStatus) return

    const moved = await autoMoveToReview(issueId, finalStatus)
    if (!isCurrent(ctx, managed, settlement)) {
      if (moved) await revertAutoReview(issueId)
      return
    }
    managed.autoMovedToReview = moved
    emitIssueSettled(issueId, executionId, finalStatus)
    logger.info({ issueId, executionId, finalStatus }, 'issue_turn_settled')
  } catch (err) {
    logger.error({ issueId, executionId, err }, 'issue_turn_delayed_settle_failed')
    if (isCurrent(ctx, managed, settlement)) emitIssueSettled(issueId, executionId, finalStatus)
  }
}

/** On process exit there is no need to wait for another live turn. */
export function flushSettleTimer(ctx: EngineContext, managed: ManagedProcess): void {
  if (!managed.settleTimer || !managed.settlement) return
  clearTimeout(managed.settleTimer)
  managed.settleTimer = undefined
  void settleAfterGrace(ctx, managed, managed.settlement)
}

// ---------- Background tasks ----------

/**
 * Mirror the CLI's live background task set. Draining it while a completion is
 * withheld arms a short grace period: the CLI normally starts a follow-up turn
 * off the task notification, and that turn's own `result` settles the issue. If
 * no turn arrives, the grace period settles it here.
 */
export function handleBackgroundTasks(
  ctx: EngineContext,
  issueId: string,
  executionId: string,
  taskIds: string[],
): void {
  const managed = ctx.pm.get(executionId)?.meta
  if (!managed || managed.state !== 'running' || managed.exitCode !== undefined) return
  managed.backgroundTasks = new Set(taskIds)
  // A snapshot can arrive after the result, even during the review grace.
  if (taskIds.length && managed.turnSettled && !managed.lastInterruptAt) {
    handleTurnRestarted(ctx, issueId, executionId)
    managed.settleHeldAt = new Date()
  }

  if (managed.bgDrainTimer) {
    clearTimeout(managed.bgDrainTimer)
    managed.bgDrainTimer = undefined
  }
  if (managed.backgroundTasks.size > 0 || !managed.settleHeldAt) return

  managed.bgDrainTimer = setTimeout(() => {
    managed.bgDrainTimer = undefined
    releaseBackgroundHold(ctx, issueId, executionId)
  }, BG_TASK_DRAIN_GRACE_MS)
}

// A timer is never evidence that a task finished. Only a snapshot can
// drain the set. Process exit and stall recovery have their own paths.
export function releaseBackgroundHold(
  ctx: EngineContext,
  issueId: string,
  executionId: string,
): void {
  const managed = ctx.pm.get(executionId)?.meta
  if (!managed?.settleHeldAt || managed.backgroundTasks.size) return
  handleTurnCompleted(ctx, issueId, executionId)
}

// ---------- Turn reopen ----------

/**
 * The engine started another turn on a process whose previous turn we already
 * settled. Reopen it and undo the automatic move to review — a status the user
 * has since changed themselves is left alone by `revertAutoReview`.
 */
export function handleTurnRestarted(
  ctx: EngineContext,
  issueId: string,
  executionId: string,
): void {
  const managed = ctx.pm.get(executionId)?.meta
  if (!managed || managed.state !== 'running') return
  if (managed.exitCode !== undefined || isSuperseded(ctx, managed)) return
  // A held result still has turnInFlight=true. Its drain callback belongs
  // to the old turn just as much as an already armed review timer does.
  const wasSettled = managed.turnSettled
  if (!wasSettled && !managed.settleHeldAt && !managed.idleFallbackTimer) return
  const undoReview = managed.autoMovedToReview
  dispatch(managed, { type: 'START_TURN' })
  if (!wasSettled) return
  logger.info({ issueId, executionId }, 'issue_turn_reopened')
  emitStateChange(issueId, executionId, 'running')

  void (async () => {
    try {
      await updateIssueSession(issueId, { sessionStatus: 'running' })
      if (undoReview) await revertAutoReview(issueId)
    } catch (err) {
      logger.error({ issueId, executionId, err }, 'issue_turn_reopen_failed')
    }
  })()
}

function handleSessionState(
  ctx: EngineContext,
  issueId: string,
  executionId: string,
  state: NonNullable<ManagedProcess['claudeState']>,
): void {
  const managed = ctx.pm.get(executionId)?.meta
  if (!managed || managed.state !== 'running' || managed.exitCode !== undefined) return

  const previous = managed.claudeState
  if (state !== 'idle') {
    if (managed.turnSettled || !previous || previous === 'idle') {
      handleTurnRestarted(ctx, issueId, executionId)
    }
    managed.claudeState = state
    return
  }

  // A trailing idle from the previous result can arrive after BKD has sent
  // a queued prompt. Wait for activity belonging to the new turn first.
  if (!managed.turnInFlight || !previous || previous === 'idle') return
  managed.claudeState = 'idle'
  if (managed.settleHeldAt) {
    if (!managed.bgDrainTimer) releaseBackgroundHold(ctx, issueId, executionId)
    return
  }

  // Idle can precede the result. Give the real result (including failures
  // and queue counts) priority, but allow a missing result to recover.
  managed.idleFallbackTimer = setTimeout(() => {
    managed.idleFallbackTimer = undefined
    handleTurnCompleted(ctx, issueId, executionId)
  }, SETTLE_GRACE_MS)
}

/** Stream hooks for one execution, wired by `register`. */
export function makeStreamHooks(
  ctx: EngineContext,
  issueId: string,
  executionId: string,
): TurnStreamHooks {
  return {
    onTurnCompleted: count => handleTurnCompleted(ctx, issueId, executionId, count),
    onSessionState: state => handleSessionState(ctx, issueId, executionId, state),
    onBackgroundTasks: taskIds => handleBackgroundTasks(ctx, issueId, executionId, taskIds),
    onTurnRestarted: () => handleTurnRestarted(ctx, issueId, executionId),
  }
}

export async function flushQueuedInputs(
  ctx: EngineContext,
  issueId: string,
  managed: ManagedProcess,
): Promise<void> {
  if (managed.state !== 'running' || managed.turnInFlight) return
  if (managed.pendingInputs.length === 0) return

  // Merge ALL queued inputs into a single message so the agent receives
  // one combined prompt instead of being sent messages one at a time.
  // Snapshot the array instead of splicing — if sendInputToRunningProcess
  // throws, the messages remain in pendingInputs for the next flush attempt.
  const all = [...managed.pendingInputs]
  const mergedPrompt = all
    .map(i => i.prompt)
    .filter(Boolean)
    .join('\n\n')
  // Use the latest model override (last wins)
  const lastModel = all.reduce<string | undefined>((acc, i) => i.model ?? acc, undefined)
  // Merge display prompts for the UI message bubble
  const mergedDisplay =
    all
      .map(i => i.displayPrompt)
      .filter(Boolean)
      .join('\n\n') || undefined

  logger.debug(
    {
      issueId,
      executionId: managed.executionId,
      mergedCount: all.length,
      promptChars: mergedPrompt.length,
    },
    'issue_queue_flush_merged_inputs',
  )

  if (lastModel) {
    await updateIssueSession(issueId, { model: lastModel })
  }
  if (managed.turnInFlight || managed.state !== 'running' || managed.pendingInputs[0] !== all[0]) return
  try {
    sendInputToRunningProcess(
      ctx,
      issueId,
      managed,
      mergedPrompt,
      mergedDisplay,
      all.at(-1)?.metadata,
    )
    // Remove only the consumed messages — new inputs queued during the
    // await above are preserved for the next flush cycle.
    dispatch(managed, { type: 'SPLICE_PENDING_INPUTS', count: all.length })
  } catch (err) {
    // Messages preserved in managed.pendingInputs for next flush attempt
    logger.error(
      { issueId, executionId: managed.executionId, err },
      'flush_queued_inputs_send_failed',
    )
    throw err
  }
}
