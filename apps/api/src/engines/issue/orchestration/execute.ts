import { getIssueWithSession, updateIssueSession } from '@/engines/engine-store'
import { engineRegistry } from '@/engines/executors'
import type { EngineContext } from '@/engines/issue/context'
import { emitDiagnosticLog, emitErrorLog } from '@/engines/issue/diagnostic'
import { emitStateChange } from '@/engines/issue/events'
import { monitorCompletion } from '@/engines/issue/lifecycle/completion-monitor'
import { makeStreamHooks } from '@/engines/issue/lifecycle/turn-completion'
import { ensureNoActiveProcess } from '@/engines/issue/process/guards'
import { withIssueLock } from '@/engines/issue/process/lock'
import { killUnregistered, register } from '@/engines/issue/process/register'
import { persistUserMessage } from '@/engines/issue/user-message'
import { getPermissionOptions, issueEnvVars, resolveExecEnvVars } from '@/engines/issue/utils/helpers'
import { createLogNormalizer } from '@/engines/issue/utils/normalizer'
import { getPidFromSubprocess } from '@/engines/issue/utils/pid'
import { ensureWorktree } from '@/engines/issue/utils/worktree'
import { resolveExecutionModel, resolveModelEnvVars } from '@/engines/model-resolver'
import type { EffortLevel } from '@bkd/shared'
import type { EngineType, PermissionPolicy, SpawnedProcess } from '@/engines/types'
import { logger } from '@/logger'
import { ROOT_DIR } from '@/root'

export async function executeIssue(
  ctx: EngineContext,
  issueId: string,
  opts: {
    engineType: EngineType
    /** Virtual engine id to persist (string), clear (null), or leave as-is (undefined). */
    engineProfileId?: string | null
    prompt: string
    workingDir?: string
    model?: string
    /** Effort to persist and use; undefined keeps the stored one. */
    effort?: EffortLevel | null
    permissionMode?: PermissionPolicy
    envVars?: Record<string, string>
    displayPrompt?: string
    metadata?: Record<string, unknown>
  },
): Promise<{ executionId: string, messageId?: string | null }> {
  return withIssueLock(ctx, issueId, async () => {
    logger.debug(
      {
        issueId,
        engineType: opts.engineType,
        model: opts.model,
        hasWorkingDir: !!opts.workingDir,
      },
      'issue_execute_requested',
    )
    const issue = await getIssueWithSession(issueId)
    if (!issue) throw new Error(`Issue not found: ${issueId}`)
    ensureNoActiveProcess(ctx, issueId)

    const executor = engineRegistry.get(opts.engineType)
    if (!executor) throw new Error(`No executor for engine type: ${opts.engineType}`)

    // Resolve the effective virtual profile under the issue lock to avoid a
    // race between concurrent execute requests targeting different engines.
    const effectiveProfileId = opts.engineProfileId !== undefined
      ? opts.engineProfileId
      : issue.engineProfileId

    // 'auto' or a model missing from the engine's list resolves to the
    // engine's default model for the spawn. DB keeps the raw selection.
    const rawModel = opts.model === 'auto' ? undefined : opts.model
    const model = await resolveExecutionModel(opts.engineType, opts.model, effectiveProfileId)
    const effort = opts.effort !== undefined ? opts.effort : issue.sessionFields.effort
    await updateIssueSession(issueId, {
      engineType: opts.engineType,
      sessionStatus: 'running',
      prompt: opts.prompt,
      model: rawModel ?? undefined,
      ...(opts.permissionMode ? { permissionMode: opts.permissionMode } : {}),
      ...(opts.engineProfileId !== undefined ? { engineProfileId: opts.engineProfileId } : {}),
      ...(opts.effort !== undefined ? { effort: opts.effort } : {}),
    })

    const baseDir = opts.workingDir ?? ROOT_DIR
    let workingDir = baseDir
    let worktreePath: string | undefined

    const permOptions = getPermissionOptions(
      opts.engineType,
      opts.permissionMode ?? issue.sessionFields.permissionMode ?? undefined,
    )
    const externalSessionId = crypto.randomUUID()
    const executionId = crypto.randomUUID()

    // Merge virtual-engine preset env vars (if this issue runs a virtual engine).
    const envVars = await resolveExecEnvVars(
      effectiveProfileId,
      opts.envVars,
      await resolveModelEnvVars(opts.engineType, opts.model, effectiveProfileId),
    )

    const normalizer = createLogNormalizer(executor)
    let spawned: SpawnedProcess | undefined
    let finalExternalSessionId: string | null
    try {
      if (issue.useWorktree) {
        worktreePath = await ensureWorktree(baseDir, issue.projectId, issueId)
        workingDir = worktreePath
      }
      ctx.pm.assertCapacity()
      spawned = await executor.spawn(
        {
          workingDir,
          prompt: opts.prompt,
          model,
          effort: effort ?? undefined,
          permissionMode: permOptions.permissionMode,
          externalSessionId,
        },
        {
          vars: issueEnvVars(envVars, issue.projectId, issueId),
          workingDir,
          projectId: issue.projectId,
          issueId,
        },
      )

      // Allow executor to override the external session ID (e.g. Codex uses server-generated thread IDs)
      finalExternalSessionId = spawned.externalSessionId === undefined ? externalSessionId : spawned.externalSessionId
      await updateIssueSession(issueId, {
        externalSessionId: finalExternalSessionId,
      })
      register(
        ctx,
        executionId,
        issueId,
        opts.engineType,
        spawned,
        line => normalizer.parse(line),
        0,
        worktreePath,
        makeStreamHooks(ctx, issueId, executionId),
        worktreePath ? baseDir : undefined,
        workingDir,
        finalExternalSessionId ?? undefined,
        issue.keepAlive,
      )
    } catch (spawnError) {
      if (spawned) killUnregistered(issueId, executionId, spawned)
      logger.error(
        { issueId, executionId, err: spawnError },
        'execute_spawn_failed_reverting_session',
      )
      const errorMsg = spawnError instanceof Error ? spawnError.message : String(spawnError)
      emitDiagnosticLog(
        issueId,
        executionId,
        `[BKD] Process spawn failed: ${errorMsg}`,
        { event: 'spawn_failed' },
      )
      emitErrorLog(issueId, executionId, errorMsg)
      await updateIssueSession(issueId, { sessionStatus: 'failed' }).catch(e =>
        logger.error({ issueId, err: e }, 'execute_spawn_failed_revert_session_error'),
      )
      emitStateChange(issueId, executionId, 'failed')
      throw spawnError
    }

    const pid = getPidFromSubprocess(spawned.subprocess)
    logger.info(
      {
        issueId,
        executionId,
        pid,
        engineType: opts.engineType,
        externalSessionId: finalExternalSessionId,
        worktreePath,
      },
      'issue_execute_spawned',
    )
    emitDiagnosticLog(
      issueId,
      executionId,
      `[BKD] Process spawned (engine=${opts.engineType}, pid=${pid}, model=${model ?? 'default'})`,
      { event: 'process_spawned', pid, engineType: opts.engineType, model },
    )
    const messageId = persistUserMessage(ctx, issueId, executionId, opts.prompt, opts.displayPrompt, opts.metadata)
    monitorCompletion(ctx, executionId, issueId, opts.engineType, false)

    return { executionId, messageId }
  })
}
