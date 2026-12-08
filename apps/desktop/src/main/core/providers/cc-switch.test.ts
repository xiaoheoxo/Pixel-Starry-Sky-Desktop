import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { importCcSwitch, parseCcSwitchEntry, readCcSwitch, scanCcSwitch } from './cc-switch'
import { ProviderStore } from './store'

const cipher = {
  available: () => true,
  encrypt: (t: string) => 'enc:' + Buffer.from(t).toString('base64'),
  decrypt: (t: string) => Buffer.from(t.replace(/^enc:/, ''), 'base64').toString(),
}

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'ccswitch-'))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const CODEX_TOML = `model_provider = "relay"
model = "gpt-6.2-sol"

[model_providers.relay]
name = "relay"
base_url = "https://relay-b.example/v1"
wire_api = "responses"
`

/** 照 CC Switch 的表结构（src-tauri/src/database/schema.rs）建一份 */
function makeDb(rows: [string, string, string, unknown, unknown?][]): void {
  mkdirSync(join(home, '.cc-switch'))
  const db = new DatabaseSync(join(home, '.cc-switch', 'cc-switch.db'))
  db.exec(`CREATE TABLE providers (id TEXT NOT NULL, app_type TEXT NOT NULL, name TEXT NOT NULL,
    settings_config TEXT NOT NULL, website_url TEXT, category TEXT, created_at INTEGER, sort_index INTEGER,
    notes TEXT, icon TEXT, icon_color TEXT, meta TEXT NOT NULL DEFAULT '{}', is_current BOOLEAN NOT NULL DEFAULT 0,
    in_failover_queue BOOLEAN NOT NULL DEFAULT 0, PRIMARY KEY (id, app_type))`)
  const insert = db.prepare('INSERT INTO providers (id, app_type, name, settings_config, meta) VALUES (?, ?, ?, ?, ?)')
  for (const [id, app, name, settings, meta] of rows)
    insert.run(id, app, name, JSON.stringify(settings), JSON.stringify(meta ?? {}))
  db.close()
}

describe('从 CC Switch 导入（docs/magpie-learn.md 第 3 条）', () => {
  it('认三种应用的配置；没有地址（官方登录）、认不出的不列', () => {
    expect(
      parseCcSwitchEntry(
        'claude',
        'a',
        '中转 A',
        {
          env: {
            ANTHROPIC_BASE_URL: 'https://a.example',
            ANTHROPIC_AUTH_TOKEN: 'sk-a-1234',
            ANTHROPIC_MODEL: 'm1',
            ANTHROPIC_DEFAULT_HAIKU_MODEL: 'small',
          },
        },
        {},
      ),
    ).toMatchObject({
      protocol: 'anthropic',
      auth: 'bearer',
      apiKey: 'sk-a-1234',
      models: ['m1', 'small'],
      smallModel: 'small',
    })
    expect(
      parseCcSwitchEntry(
        'claude',
        'b',
        'B',
        { env: { ANTHROPIC_BASE_URL: 'https://b.example/v1', ANTHROPIC_API_KEY: 'k' } },
        { apiFormat: 'openai_chat' },
      ),
    ).toMatchObject({ protocol: 'chat', auth: 'bearer', smallModel: null })
    expect(parseCcSwitchEntry('claude', 'c', 'C', { env: { ANTHROPIC_API_KEY: 'k' } }, {})).toBeNull()
    // 两个都填：取 Token，配 bearer（不能把 Token 当 x-api-key 发）
    expect(
      parseCcSwitchEntry(
        'claude',
        'e',
        'E',
        { env: { ANTHROPIC_BASE_URL: 'https://e.example', ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_API_KEY: 'k' } },
        {},
      ),
    ).toMatchObject({ auth: 'bearer', apiKey: 't' })
    expect(
      parseCcSwitchEntry(
        'claude',
        'f',
        'F',
        { env: { ANTHROPIC_BASE_URL: 'https://f.example', ANTHROPIC_API_KEY: 'k' } },
        {},
      ),
    ).toMatchObject({ auth: 'x-api-key', apiKey: 'k' })
    expect(
      parseCcSwitchEntry('codex', 'd', 'D', { auth: { OPENAI_API_KEY: 'sk-d' }, config: CODEX_TOML }, {}),
    ).toMatchObject({
      protocol: 'responses',
      baseUrl: 'https://relay-b.example/v1',
      apiKey: 'sk-d',
      models: ['gpt-6.2-sol'],
    })
    expect(parseCcSwitchEntry('codex', 'e', 'E', { config: 'not = [toml' }, {})).toBeNull()
    expect(
      parseCcSwitchEntry(
        'gemini',
        'f',
        'F',
        { env: { GOOGLE_GEMINI_BASE_URL: 'https://g.example', GEMINI_API_KEY: 'gk', GEMINI_MODEL: 'gemini-4' } },
        {},
      ),
    ).toMatchObject({ protocol: 'gemini', models: ['gemini-4'] })
    expect(parseCcSwitchEntry('opencode', 'g', 'G', {}, {})).toBeNull()
  })

  it('没装返回 null；扫描只给 Key 末 4 位，标出已有和地址不合规的；导入后 Key 存进来、已有的跳过', () => {
    expect(readCcSwitch(home)).toBeNull()
    makeDb([
      [
        'a',
        'claude',
        '中转 A',
        { env: { ANTHROPIC_BASE_URL: 'https://a.example/', ANTHROPIC_AUTH_TOKEN: 'sk-a-9f3a', ANTHROPIC_MODEL: 'm1' } },
      ],
      [
        'b',
        'claude',
        'DeepSeek',
        { env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: 'x' } },
      ],
      ['c', 'claude', '明文', { env: { ANTHROPIC_BASE_URL: 'http://relay.example.com', ANTHROPIC_AUTH_TOKEN: 'x' } }],
      ['d', 'codex', '中转 B', { auth: { OPENAI_API_KEY: 'sk-b-a02e' }, config: CODEX_TOML }],
      ['official', 'claude', 'Claude 官方', { env: {} }],
    ])
    const store = new ProviderStore(join(home, 'providers'), cipher)
    store.save({ name: '已有', protocol: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic', apiKey: 'k' })
    const scan = scanCcSwitch(store, home)
    expect(scan.found).toBe(true)
    expect(scan.items.map(i => [i.name, i.exists, !!i.problem, i.keyHint])).toEqual([
      ['中转 A', false, false, '9f3a'],
      ['DeepSeek', true, false, 'x'],
      ['明文', false, true, 'x'],
      ['中转 B', false, false, 'a02e'],
    ])
    expect(JSON.stringify(scan)).not.toContain('sk-a-9f3a')
    expect(
      importCcSwitch(
        store,
        scan.items.map(i => i.ref),
        home,
      ),
    ).toBe(2)
    const added = store.state().providers.filter(p => p.name !== '已有')
    expect(added.map(p => [p.name, p.protocol, p.baseUrl, p.keyHint])).toEqual([
      ['中转 A', 'anthropic', 'https://a.example', '9f3a'],
      ['中转 B', 'responses', 'https://relay-b.example/v1', 'a02e'],
    ])
    expect(store.resolve(added[0].id)?.apiKey).toBe('sk-a-9f3a')
    // 再导一次：都已有了
    expect(
      importCcSwitch(
        store,
        scan.items.map(i => i.ref),
        home,
      ),
    ).toBe(0)
  })

  it('旧版 config.json 也认', () => {
    mkdirSync(join(home, '.cc-switch'))
    writeFileSync(
      join(home, '.cc-switch', 'config.json'),
      JSON.stringify({
        claude: {
          providers: {
            x: {
              name: '旧的',
              settingsConfig: { env: { ANTHROPIC_BASE_URL: 'https://old.example', ANTHROPIC_AUTH_TOKEN: 't' } },
            },
          },
        },
      }),
    )
    expect(readCcSwitch(home)?.map(e => e.name)).toEqual(['旧的'])
  })
})
