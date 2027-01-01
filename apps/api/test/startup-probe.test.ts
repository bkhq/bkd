import { beforeEach, describe, expect, test } from 'bun:test'
import { inArray } from 'drizzle-orm'
import { cacheDel, cacheDelByPrefix } from '../src/cache'
import { db } from '../src/db'
import { saveProbeResults } from '../src/db/helpers'
import { appSettings as appSettingsTable } from '../src/db/schema'
import { engineRegistry } from '../src/engines/executors'
import { __resetProbeInFlightForTests, getDetectedEngineModels, getEngineDiscovery } from '../src/engines/startup-probe'
import type { EngineExecutor } from '../src/engines/types'
import './setup'

async function clearProbeState(): Promise<void> {
  // Reset the module-level in-flight probe first. On CI an earlier test file
  // may have kicked off a real probe that's still in flight when we run;
  // without this reset our mocked probe would dedupe onto the real one and
  // never call our fake executor.
  __resetProbeInFlightForTests()
  await cacheDel('engines:available')
  await cacheDelByPrefix('engines:models:')
  await db
    .delete(appSettingsTable)
    .where(inArray(appSettingsTable.key, ['probe:engines', 'probe:models']))
}

// Default 5s per-test timeout is too tight on CI runners: earlier test files
// kick off fire-and-forget real probes that contend for the event loop, so
// bump the per-test timeout for this file.
const TEST_TIMEOUT_MS = 30_000

describe('startup probe deep behavior', () => {
  beforeEach(async () => {
    await clearProbeState()
  })

  test('deduplicates concurrent live probes into a single executor probe', async () => {
    let availabilityCalls = 0
    let modelsCalls = 0

    const fakeExecutor: EngineExecutor = {
      engineType: 'codex',
      protocol: 'stream-json',
      capabilities: [],
      spawn: async () => {
        throw new Error('not used in probe test')
      },
      spawnFollowUp: async () => {
        throw new Error('not used in probe test')
      },
      cancel: async () => {},
      normalizeLog: () => null,
      getAvailability: async () => {
        availabilityCalls += 1
        await Bun.sleep(30)
        return {
          engineType: 'codex',
          installed: true,
          authStatus: 'authenticated',
        }
      },
      getModels: async () => {
        modelsCalls += 1
        await Bun.sleep(30)
        return [{ id: 'auto', name: 'Auto', isDefault: true }]
      },
    }

    const originalGetAll = engineRegistry.getAll.bind(engineRegistry)
    ;(engineRegistry as any).getAll = () => [fakeExecutor]

    try {
      const [a, b, c] = await Promise.all([
        getEngineDiscovery(),
        getEngineDiscovery(),
        getEngineDiscovery(),
      ])

      expect(availabilityCalls).toBe(1)
      expect(modelsCalls).toBe(1)
      expect(a.engines[0]?.engineType).toBe('codex')
      expect(b.models.codex?.length).toBe(1)
      expect(c.models.codex?.[0]?.id).toBe('auto')

      // Subsequent call should hit memory cache and avoid another live probe.
      await getEngineDiscovery()
      expect(availabilityCalls).toBe(1)
      expect(modelsCalls).toBe(1)
    } finally {
      ;(engineRegistry as any).getAll = originalGetAll
      await clearProbeState()
    }
  }, TEST_TIMEOUT_MS)

  test('after clearing cache and DB, a new call runs a fresh live probe', async () => {
    let availabilityCalls = 0
    let modelsCalls = 0

    const fakeExecutor: EngineExecutor = {
      engineType: 'codex',
      protocol: 'stream-json',
      capabilities: [],
      spawn: async () => {
        throw new Error('not used in probe test')
      },
      spawnFollowUp: async () => {
        throw new Error('not used in probe test')
      },
      cancel: async () => {},
      normalizeLog: () => null,
      getAvailability: async () => {
        availabilityCalls += 1
        return {
          engineType: 'codex',
          installed: true,
          authStatus: 'authenticated',
        }
      },
      getModels: async () => {
        modelsCalls += 1
        return [{ id: 'auto', name: 'Auto', isDefault: true }]
      },
    }

    const originalGetAll = engineRegistry.getAll.bind(engineRegistry)
    ;(engineRegistry as any).getAll = () => [fakeExecutor]

    try {
      await getEngineDiscovery()
      expect(availabilityCalls).toBe(1)
      expect(modelsCalls).toBe(1)

      await clearProbeState()
      await getEngineDiscovery()
      expect(availabilityCalls).toBe(2)
      expect(modelsCalls).toBe(2)
    } finally {
      ;(engineRegistry as any).getAll = originalGetAll
      await clearProbeState()
    }
  }, TEST_TIMEOUT_MS)

  test('a cold memory cache serves models from stored probe results without spawning the CLI', async () => {
    await saveProbeResults(
      engineRegistry.getAll().map(({ engineType }) => ({
        engineType,
        installed: engineType === 'codex',
        authStatus: engineType === 'codex' ? 'authenticated' : 'unknown',
      })),
      { codex: [{ id: 'stored', name: 'Stored', isDefault: true }] },
    )

    let modelsCalls = 0
    const executor = engineRegistry.get('codex')!
    const original = executor.getModels.bind(executor)
    executor.getModels = async () => {
      modelsCalls += 1
      return []
    }

    try {
      const models = await Promise.all([getDetectedEngineModels('codex'), getDetectedEngineModels('codex')])
      expect(models[0]?.[0]?.id).toBe('stored')
      expect(models[1]?.[0]?.id).toBe('stored')
      expect(modelsCalls).toBe(0)
    } finally {
      executor.getModels = original
      await clearProbeState()
    }
  }, TEST_TIMEOUT_MS)
})
