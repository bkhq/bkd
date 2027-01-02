import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getClaudeUsage, parseModelWindows } from '@/engines/executors/claude/usage'

/**
 * Offline degradation tests for the Claude usage proxy. Points HOME at an empty
 * temp dir and stubs Keychain lookup and fetch so no real credentials are used.
 */
describe('getClaudeUsage (offline)', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const spawn = Bun.spawn
  let keychain: ReturnType<typeof spyOn<typeof Bun, 'spawn'>>
  let fetchUsage: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>
  let tmpHome: string
  let prevHome: string | undefined
  let prevApiKey: string | undefined

  beforeEach(() => {
    prevHome = process.env.HOME
    prevApiKey = process.env.ANTHROPIC_API_KEY
    tmpHome = mkdtempSync(join(tmpdir(), 'bkd-usage-'))
    process.env.HOME = tmpHome
    delete process.env.ANTHROPIC_API_KEY
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' })
    keychain = spyOn(Bun, 'spawn').mockImplementation(() =>
      spawn([process.execPath, '-e', 'process.exit(1)'], { stdout: 'pipe', stderr: 'ignore' }))
    fetchUsage = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      five_hour: { utilization: 7 },
    }))
  })

  afterEach(() => {
    fetchUsage.mockRestore()
    keychain.mockRestore()
    Object.defineProperty(process, 'platform', platform)
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    if (prevApiKey === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = prevApiKey
    rmSync(tmpHome, { recursive: true, force: true })
  })

  test('no credentials and no API key → no_credentials', async () => {
    const usage = await getClaudeUsage()
    expect(usage.available).toBe(false)
    expect(usage.reason).toBe('no_credentials')
  })

  test('no credentials but API key present → api_key_mode', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test'
    const usage = await getClaudeUsage()
    expect(usage.available).toBe(false)
    expect(usage.reason).toBe('api_key_mode')
  })

  test('uses the macOS Keychain OAuth token when the file is missing', async () => {
    keychain.mockImplementation(() => spawn(
      [process.execPath, '-e', 'console.log(JSON.stringify({ claudeAiOauth: { accessToken: "keychain-test-token" } }))'],
      { stdout: 'pipe', stderr: 'ignore' },
    ))

    expect(await getClaudeUsage()).toMatchObject({
      available: true,
      fiveHour: { usedPercentage: 7 },
    })
    expect(keychain).toHaveBeenCalledWith(
      ['/usr/bin/security', 'find-generic-password', '-s', 'Claude Code-credentials', '-w'],
      expect.objectContaining({ stdout: 'pipe', stderr: 'ignore' }),
    )
    expect(fetchUsage.mock.calls[0]?.[1]?.headers).toMatchObject({
      Authorization: 'Bearer keychain-test-token',
    })
  })

  test('does not run Keychain lookup on Linux', async () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })

    expect(await getClaudeUsage()).toEqual({ available: false, reason: 'no_credentials' })
    expect(keychain).not.toHaveBeenCalled()
    expect(fetchUsage).not.toHaveBeenCalled()
  })
})

describe('parseModelWindows', () => {
  // Shape observed in a live probe of GET /api/oauth/usage (2026-07-17)
  const limits = [
    { kind: 'session', group: 'session', percent: 6, severity: 'normal', resets_at: '2026-07-17T15:00:00Z', scope: null, is_active: false },
    { kind: 'weekly_all', group: 'weekly', percent: 19, severity: 'normal', resets_at: '2026-07-20T00:00:00Z', scope: null, is_active: true },
    { kind: 'weekly_scoped', group: 'weekly', percent: 17, severity: 'normal', resets_at: '2026-07-20T00:00:00Z', scope: { model: { id: null, display_name: 'Fable' }, surface: null }, is_active: false },
  ]

  test('extracts model-scoped weekly windows only', () => {
    expect(parseModelWindows(limits)).toEqual([
      { model: 'Fable', usedPercentage: 17, resetsAt: '2026-07-20T00:00:00Z' },
    ])
  })

  test('drops malformed entries and tolerates non-array input', () => {
    expect(parseModelWindows(undefined)).toEqual([])
    expect(parseModelWindows('nope')).toEqual([])
    expect(parseModelWindows([
      null,
      { kind: 'weekly_scoped', percent: 10, scope: null },
      { kind: 'weekly_scoped', percent: 'high', scope: { model: { display_name: 'Fable' } } },
      { kind: 'weekly_scoped', percent: 10, resets_at: 42, scope: { model: { display_name: 'Opus' } } },
    ])).toEqual([
      { model: 'Opus', usedPercentage: 10, resetsAt: null },
    ])
  })
})
