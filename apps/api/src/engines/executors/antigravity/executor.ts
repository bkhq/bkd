import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { safeEnv } from '@/engines/safe-env'
import { resolveCommand, runCommand, spawnNode } from '@/engines/spawn'
import type {
  EngineAvailability,
  EngineCapability,
  EngineExecutor,
  EngineModel,
  ExecutionEnv,
  FollowUpOptions,
  SpawnedProcess,
  SpawnOptions,
} from '@/engines/types'
import { AntigravityLogNormalizer, parseJsonObject, text } from './normalize'

const ENGINE_TYPE = 'antigravity' as const

function resolveBinary(): string | null {
  const fromPath = resolveCommand('agy')
  if (fromPath) return fromPath
  for (const path of [join(homedir(), '.local/bin/agy'), join(homedir(), '.local/share/agy/bin/agy')]) {
    try {
      accessSync(path, constants.X_OK)
      return path
    } catch {
      // Try the next installation path.
    }
  }
  return null
}

export function parseAntigravityModels(stdout: string): EngineModel[] {
  const data = parseJsonObject(stdout)
  if (data?.status !== 'SUCCESS' || !Array.isArray(data.command?.data?.models)) return []
  return data.command.data.models.flatMap((model: { id?: unknown, label?: unknown } | null) => {
    const id = text(model?.id)
    return id ? [{ id, name: text(model?.label) ?? id }] : []
  })
}

async function probe(binary: string, args: string[], timeout: number) {
  try {
    return await runCommand([binary, ...args], { timeout, env: safeEnv({}, ENGINE_TYPE) })
  } catch {
    return undefined
  }
}

export class AntigravityExecutor implements EngineExecutor {
  readonly engineType = ENGINE_TYPE
  readonly protocol = 'stream-json' as const
  readonly capabilities: EngineCapability[] = ['plan-mode']

  async getAvailability(): Promise<EngineAvailability> {
    const binaryPath = resolveBinary()
    if (!binaryPath) return { engineType: ENGINE_TYPE, installed: false, authStatus: 'unknown' }
    const result = await probe(binaryPath, ['--version'], 5_000)
    if (result?.code !== 0) return { engineType: ENGINE_TYPE, installed: false, authStatus: 'unknown' }
    const version = result.stdout.trim().match(/\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?\b/)?.[0]
    const auth = await probe(binaryPath, ['--no-server', 'login', '--status'], 5_000)
    const authStatus = auth?.code === 0 ? 'authenticated' : auth?.code === 1 ? 'unauthenticated' : 'unknown'
    return { engineType: ENGINE_TYPE, installed: true, binaryPath, version, authStatus }
  }

  async getModels(): Promise<EngineModel[]> {
    const binary = resolveBinary()
    if (!binary) return []
    const result = await probe(binary, ['--no-server', '--output-format', 'json', 'models'], 10_000)
    return result?.code === 0 ? parseAntigravityModels(result.stdout) : []
  }

  async spawn(options: SpawnOptions, env: ExecutionEnv): Promise<SpawnedProcess> {
    return this.spawnTurn(options, env, null)
  }

  async spawnFollowUp(options: FollowUpOptions, env: ExecutionEnv): Promise<SpawnedProcess> {
    return this.spawnTurn(options, env, options.sessionId)
  }

  async cancel(process: SpawnedProcess): Promise<void> {
    process.cancel()
    const timeout = setTimeout(() => process.subprocess.kill(9), 5_000)
    try {
      await process.subprocess.exited
    } finally {
      clearTimeout(timeout)
    }
  }

  private defaultNormalizer = new AntigravityLogNormalizer()

  normalizeLog(line: string) {
    return this.defaultNormalizer.parse(line)
  }

  createNormalizer() {
    return new AntigravityLogNormalizer()
  }

  private spawnTurn(options: SpawnOptions, env: ExecutionEnv, sessionId: string | null): SpawnedProcess {
    const binary = resolveBinary()
    if (!binary) throw new Error('Antigravity CLI (agy) was not found')
    const args = [
      binary,
      '--no-server',
      '--add-dir',
      options.workingDir,
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
    ]
    if (sessionId) args.push('--conversation', sessionId)
    if (options.model && options.model !== 'auto') args.push('--model', options.model)
    if (options.permissionMode === 'plan') args.push('--mode', 'plan')
    if (options.permissionMode === 'auto') args.push('--mode', 'accept-edits')

    const process = spawnNode(args, {
      cwd: options.workingDir,
      env: safeEnv({ ...options.env, ...env.vars }, ENGINE_TYPE),
      input: `${JSON.stringify({ event: 'user', message: { content: options.prompt } })}\n`,
    })
    return {
      subprocess: process,
      stdout: process.stdout,
      stderr: process.stderr,
      cancel: () => process.kill(15),
      externalSessionId: sessionId,
      settleOnExit: true,
      spawnCommand: args.join(' '),
    }
  }
}
