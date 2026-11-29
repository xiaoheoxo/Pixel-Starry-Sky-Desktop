import { CHAT_PROJECT_ID, ENGINES, type EngineInfo } from '@pixelsky/protocol'
import { expect, it, vi } from 'vitest'
import { parseRequestedSession, resolveRequestedSession } from './extension-session-selection'

const raw = {
  project_id: 'project',
  title: 'Assembly',
  engine: 'codex',
  source: 'platform',
  source_id: '8',
  model: 'configured-model',
  effort: 'high',
  first_message: 'Verify settings',
}

function fixture() {
  const model = {
    id: raw.model,
    label: 'Configured',
    efforts: ['high' as const],
    defaultEffort: null,
    inputModalities: [],
    isDefault: false,
  }
  const engine: EngineInfo = { ...ENGINES.codex, status: 'ready', version: 'fixture', path: '', message: null }
  return {
    engine: {
      projects: () => [{ id: 'project', path: 'fixture', name: 'Fixture', addedAt: 0 }],
      engines: async () => [engine],
      accounts: async () => ({
        engine: 'codex' as const,
        current: 'default',
        accounts: [{ id: 'default', status: 'ok' as const, email: null, plan: null, label: null, addedAt: 0 }],
        auto: { enabled: false, order: 'list' as const, switchBack: false, notice: false },
      }),
      engineCatalog: async () => ({ outputStyles: [], currentOutputStyle: null, models: [model] }),
    },
    platformAccount: () => 'fixture-account',
    provider: () => null,
    validateRoute: vi.fn(async () => {}),
  }
}

it('preserves explicit project, engine, model, effort and platform group without selecting a default', async () => {
  const host = fixture()
  const parsed = parseRequestedSession(raw)
  const selected = await resolveRequestedSession(parsed, host)
  expect(selected).toEqual({
    projectId: 'project',
    engine: 'codex',
    model: 'configured-model',
    effort: 'high',
    provider: null,
    platform: { groupId: '8', account: 'fixture-account' },
    nativeAccount: null,
  })
  expect(host.validateRoute).toHaveBeenCalledExactlyOnceWith({
    engine: selected.engine,
    model: selected.model,
    provider: null,
    platform: selected.platform,
  })
  expect(parsed.firstMessage).toBe('Verify settings')
})

it('resolves the built-in chat project without a registered workspace', async () => {
  const host = fixture()
  const parsed = parseRequestedSession({ ...raw, project_id: CHAT_PROJECT_ID })
  await expect(resolveRequestedSession(parsed, host)).resolves.toMatchObject({ projectId: CHAT_PROJECT_ID })
})

it('rejects unavailable models, strengths, accounts and routes instead of replacing them', async () => {
  const host = fixture()
  expect(() => parseRequestedSession({ ...raw, effort: 'unspecified' })).toThrow()
  expect(() => parseRequestedSession({ ...raw, first_message: ' /compact' })).toThrow()
  await expect(resolveRequestedSession(parseRequestedSession({ ...raw, effort: 'low' }), host)).rejects.toThrow(
    '思考强度',
  )
  await expect(
    resolveRequestedSession(parseRequestedSession({ ...raw, source: 'native', source_id: 'other' }), host),
  ).rejects.toThrow('账号')
  await expect(
    resolveRequestedSession(
      parseRequestedSession({ ...raw, source: 'native', source_id: 'default', model: 'unlisted' }),
      host,
    ),
  ).rejects.toThrow('模型')
  host.validateRoute.mockRejectedValueOnce(new Error('指定线路不可用'))
  await expect(resolveRequestedSession(parseRequestedSession(raw), host)).rejects.toThrow('指定线路不可用')
})
