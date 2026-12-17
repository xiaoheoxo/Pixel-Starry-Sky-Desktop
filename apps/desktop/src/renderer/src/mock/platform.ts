// 演示模式下的平台目录（--demo）。真实目录来自适配层 /v1/platform/groups（docs/ui/platform-groups.md）
import {
  ENGINES,
  type ApprovalRule,
  type Effort,
  type EngineCatalog,
  type EngineConfig,
  type EngineLocalConfig,
} from '@pixelsky/protocol'
import type { EngineLite } from '@/data/types'
import type { PlatformGroupInfo, PlatformGroupKey, PlatformKeyMode } from '../../../shared/types/platform-catalog'
import type { CcSwitchScan, ProvidersState } from '../../../shared/types/providers'

export const demoPlatformGroups: PlatformGroupInfo[] = [
  {
    id: '11',
    name: 'Claude 官方线路',
    description: '直连官方，稳定',
    platform: 'anthropic',
    rate_multiplier: 1,
    billing_source: 'balance_only',
    badge: 'new',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5'],
  },
  {
    id: '12',
    name: 'Pro 月卡',
    description: '订阅额度内不扣余额',
    platform: 'anthropic',
    rate_multiplier: 1,
    billing_source: 'plan_only',
    badge: 'beta',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5'],
  },
  {
    id: '13',
    name: '特价线路',
    description: '高峰期可能排队',
    platform: 'anthropic',
    rate_multiplier: 0.6,
    billing_source: 'balance_only',
    note: '满血 Claude，按量扣余额，最划算；高峰期可能排队',
    badge: 'recommended',
    models: ['claude-sonnet-5-5', 'claude-haiku-4-5'],
  },
]

/** 演示用户在网站上自己建过 Key 的线路（Pro 月卡没建过） */
const DEMO_OWN_KEYS: Record<string, string> = { '11': '工作用', '13': 'Pixel CLI · default' }

/**
 * 每条线路按「扣费用的 Key」会记在哪把 Key 上（docs/ui/platform-key-mode.md）：
 * 自动都是客户端专用的托管 Key；我的 Key 有用户的就用它，没有的线路仍是托管 Key
 */
export function demoPlatformKeys(mode: PlatformKeyMode): Record<string, PlatformGroupKey> {
  return Object.fromEntries(
    demoPlatformGroups.map(g => {
      const own = DEMO_OWN_KEYS[g.id]
      const key =
        mode === 'own' && own ? { name: own, own: true } : { name: `像素星空 · ${g.name} · 演示电脑`, own: false }
      return [g.id, key]
    }),
  )
}

/** 演示模式下本机引擎的检测结果（设置 › 本机引擎） */
export const demoEngineStatus: EngineLite[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    status: 'ready',
    version: '2.1.291',
    // 演示「有新版本」提示（docs/ui/engine-update.md）
    latestVersion: '2.1.300',
    message: null,
    account: { email: 'linxia@example.com', plan: 'max_20x' },
    // 订阅登录（claude.ai）：授权卡显示多账号（docs/ui/engine-accounts-claude.md）
    auth: { kind: 'login' },
    path: 'C:\\Users\\linxia\\.local\\bin\\claude.exe',
    caps: {
      permissionModes: ['ask', 'edits', 'plan', 'full'],
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      ultracode: true,
      fast: true,
      thinkingSummaries: true,
      selfUpdate: true,
      launchSettings: true,
      pluginCommands: true,
      platformSwitch: true,
    },
  },
  {
    id: 'codex',
    name: 'Codex',
    // 演示「③ ChatGPT 授权」还没授权（docs/ui/model-channels.md §4.3）
    status: 'unauthenticated',
    version: '0.162.1',
    message: 'Codex is not signed in. Run codex login.',
    path: 'C:\\Users\\linxia\\AppData\\Roaming\\npm\\codex.cmd',
    caps: {
      permissionModes: ['ask', 'edits', 'auto', 'full'],
      efforts: ['low', 'medium', 'high', 'xhigh'],
      ultracode: false,
      fast: true,
      thinkingSummaries: true,
      selfUpdate: false,
      launchSettings: false,
      pluginCommands: false,
      platformSwitch: true,
    },
  },
  {
    // 演示里也显示为已装好，方便截图（真实状态来自适配器的 checkLaunch）
    id: 'pixel',
    name: ENGINES.pixel.name,
    status: 'ready',
    version: '0.1.0',
    message: null,
    path: 'C:\\Users\\linxia\\AppData\\Roaming\\npm\\pixelsky.cmd',
    caps: {
      permissionModes: ['ask', 'edits', 'plan', 'full'],
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      ultracode: false,
      fast: false,
      thinkingSummaries: false,
      selfUpdate: false,
      launchSettings: false,
      pluginCommands: false,
      platformSwitch: false,
    },
  },
  {
    // Antigravity 已登录（Google AI Ultra + 演示目录与额度，docs/antigravity-engine.md §14–§15）
    id: 'antigravity',
    name: ENGINES.antigravity.name,
    status: 'ready',
    version: '1.5.9',
    // 演示列表里的「更新」按钮
    latestVersion: '1.6.0',
    message: null,
    account: { plan: 'Google AI Ultra' },
    auth: { kind: 'login' },
    path: 'C:\\Users\\linxia\\AppData\\Local\\agy\\bin\\agy.exe',
    caps: {
      permissionModes: ENGINES.antigravity.caps.permissionModes,
      efforts: ENGINES.antigravity.caps.efforts,
      ultracode: false,
      fast: false,
      thinkingSummaries: false,
      selfUpdate: true,
      launchSettings: false,
      pluginCommands: false,
      platformSwitch: true,
    },
  },
  {
    // 用户自己装的 oh-my-pi（docs/omp-engine.md）
    id: 'omp',
    name: ENGINES.omp.name,
    status: 'ready',
    version: '19.1.0',
    message: null,
    path: 'C:\\Users\\linxia\\AppData\\Local\\omp\\omp.exe',
    caps: {
      permissionModes: ENGINES.omp.caps.permissionModes,
      efforts: ENGINES.omp.caps.efforts,
      ultracode: false,
      fast: false,
      thinkingSummaries: false,
      selfUpdate: true,
      launchSettings: false,
      pluginCommands: false,
      platformSwitch: false,
    },
  },
]

/** 演示模式下 Claude Code 报上来的输出风格（设置 › 本机引擎 › 对话） */
export const demoEngineCatalog: EngineCatalog = {
  outputStyles: ['default', 'Proactive', 'Concise', 'Explanatory', 'Learning'],
  currentOutputStyle: 'default',
  // 设置 › 本机引擎 › 上下文里的模型窗口列表
  models: [
    {
      id: 'opus',
      label: 'Opus',
      resolved: 'claude-opus-5-5',
      efforts: [],
      defaultEffort: null,
      inputModalities: [],
      isDefault: true,
    },
    {
      id: 'sonnet',
      label: 'Sonnet',
      resolved: 'claude-sonnet-5-5',
      efforts: [],
      defaultEffort: null,
      inputModalities: [],
      isDefault: false,
    },
  ],
}

/** 演示模式下 Codex 报上来的模型（和真机 Codex 0.162 的 model/list 一样的形状） */
const codexModel = (
  id: string,
  label: string,
  isDefault = false,
  efforts: Effort[] = ['low', 'medium', 'high', 'xhigh'],
) => ({
  id,
  label,
  efforts,
  defaultEffort: 'medium' as const,
  inputModalities: ['text', 'image'],
  isDefault,
})
export const demoCodexCatalog: EngineCatalog = {
  outputStyles: [],
  currentOutputStyle: null,
  models: [
    // GPT-6.3 Astra 报 Persistent（docs/ui/persistent-effort.md）
    codexModel('gpt-6.3-astra', 'GPT-6.3 Astra', false, [
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'ultra',
      'persistent',
    ]),
    codexModel('gpt-6.1-sol', 'GPT-6.1-Sol', true),
    codexModel('gpt-6-astra', 'GPT-6-Astra'),
    codexModel('gpt-6-sol', 'GPT-6-Sol'),
    codexModel('gpt-6-luna', 'GPT-6-Luna'),
    codexModel('gpt-5.5', 'GPT-5.5'),
  ],
}

/** 演示模式下 Antigravity 报上来的 Gemini 模型（④ Google 账号） */
const agyModel = (id: string, label: string, isDefault = false) => ({
  id,
  label,
  efforts: ['low', 'medium', 'high'] as Array<'low' | 'medium' | 'high'>,
  defaultEffort: 'medium' as const,
  inputModalities: ['text', 'image'],
  isDefault,
})
export const demoAgyCatalog: EngineCatalog = {
  outputStyles: [],
  currentOutputStyle: null,
  models: [
    agyModel('gemini-4-carbon', 'Gemini 4 Carbon', true),
    agyModel('gemini-4-argon', 'Gemini 4 Argon'),
    agyModel('gemini-4-hydrogen', 'Gemini 4 Hydrogen'),
    agyModel('gemini-3.8-flash', 'Gemini 3.8 Flash'),
    agyModel('gemini-pro-orchestrator', 'Gemini Pro Orchestrator'),
  ],
}

const demoLocal = (): EngineLocalConfig => ({
  path: null,
  args: [],
  env: {},
  compactModel: null,
  defaults: {
    model: null,
    effort: 'high',
    permissionMode: 'edits',
    ultracode: false,
    fast: false,
    thinkingSummaries: true,
  },
  outputStyle: null,
  contextWindows: { platform: {}, self: {} },
  askQuestions: true,
  autoPlan: true,
  autoCompactPct: null,
  autoCompactTokens: null,
  hidden: false,
  rememberChoices: false,
  peerMessages: false,
  peekSessions: 'off',
  peerSend: false,
  browserTools: 'off',
  subagentModel: null,
  subagentEffort: null,
  inputPrediction: 'off',
  autoReviewModel: null,
  resetCreditAuto: null,
})

/** 演示模式下本机引擎的配置（设置 › 本机引擎 › 详情；只改内存） */
/** 设置 › 本机引擎 › 始终允许的规则（演示）：projectId 对不上演示项目时界面写「项目已移除」 */
export const demoApprovalRules: ApprovalRule[] = [
  {
    id: 'r1',
    engine: 'codex',
    scope: 'project',
    projectId: 'p-demo',
    kind: 'command',
    value: 'pnpm test',
    createdAt: 0,
  },
  {
    id: 'r2',
    engine: 'codex',
    scope: 'user',
    projectId: null,
    kind: 'command',
    value: 'git status --short',
    createdAt: 0,
  },
  {
    id: 'r3',
    engine: 'codex',
    scope: 'user',
    projectId: null,
    kind: 'tool',
    value: 'github / search_issues',
    createdAt: 0,
  },
  {
    id: 'r4',
    engine: 'pixel',
    scope: 'user',
    projectId: null,
    kind: 'tool',
    value: 'mcp__context7__query-docs',
    createdAt: 0,
  },
]

export const demoEngineConfig: EngineConfig = {
  dot: demoLocal(),
  claude: demoLocal(),
  codex: demoLocal(),
  pixel: demoLocal(),
  antigravity: demoLocal(),
  omp: demoLocal(),
}

/** 演示用的两条自定义 API（docs/ui/custom-api.md §5 A4） */
export const demoProviders: ProvidersState = {
  persistent: true,
  warning: null,
  providers: [
    {
      id: 'demo-deepseek',
      name: 'DeepSeek 兼容',
      template: 'custom',
      protocol: 'anthropic',
      baseUrl: 'https://api.example.com/anthropic',
      auth: 'x-api-key',
      models: [{ id: 'deepseek-chat', priceRef: 'claude-haiku-4-5' }, { id: 'deepseek-reasoner' }],
      smallModel: 'deepseek-chat',
      modelFallback: true,
      keyHint: 'a1b2',
      headerNames: [],
      insecure: false,
      createdAt: 1_760_000_000_000,
      updatedAt: 1_760_000_000_000,
    },
    {
      id: 'demo-gateway',
      name: '公司网关',
      template: 'custom',
      protocol: 'responses',
      baseUrl: 'http://192.168.1.20:8080/v1',
      auth: 'bearer',
      models: [{ id: 'gpt-5' }, { id: 'gpt-5-mini' }],
      smallModel: null,
      modelFallback: true,
      keyHint: '9f3c',
      headerNames: ['X-Org'],
      insecure: true,
      createdAt: 1_760_000_000_000,
      updatedAt: 1_760_000_000_000,
    },
    {
      // OpenAI Chat 协议的中转：「看图」有自动判断的各种情况，也有手动指定的
      id: 'demo-grok-relay',
      name: 'Grok 中转',
      template: 'custom',
      protocol: 'chat',
      baseUrl: 'https://relay.example.com/v1',
      auth: 'bearer',
      models: [
        { id: 'grok-4.7-fast-reasoning' },
        { id: 'grok-4', images: true },
        { id: 'xai/grok-4.7' },
        { id: 'qwen3-vl-plus' },
        { id: 'grok-code-fast-1' },
      ],
      smallModel: null,
      modelFallback: true,
      keyHint: '7c1e',
      headerNames: [],
      insecure: false,
      createdAt: 1_760_000_000_000,
      updatedAt: 1_760_000_000_000,
    },
    {
      // Gemini 协议：只给 Antigravity（docs/ui/custom-api.md §15）
      id: 'demo-gemini-studio',
      name: 'Google AI Studio',
      template: 'google',
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      auth: 'x-api-key',
      models: [{ id: 'gemini-3.1-pro' }, { id: 'gemini-3.8-flash' }],
      smallModel: null,
      modelFallback: true,
      costMultiplier: 0.6,
      keyHint: '2b9d',
      headerNames: [],
      insecure: false,
      createdAt: 1_760_000_000_000,
      updatedAt: 1_760_000_000_000,
    },
    {
      // 列表的状态标签（docs/ui/custom-api.md §16）：名称、地址都很长，没有 Key，还没填模型
      id: 'demo-openrouter',
      name: 'OpenRouter 多模型中转（公司账号，研发部共用）',
      template: 'custom',
      protocol: 'chat',
      baseUrl: 'https://openrouter.ai/api/v1/team-shared-research-department',
      auth: 'bearer',
      models: [],
      smallModel: null,
      modelFallback: true,
      keyHint: null,
      headerNames: [],
      insecure: false,
      createdAt: 1_760_000_000_000,
      updatedAt: 1_760_000_000_000,
    },
  ],
}

/** CC Switch 里找到的接口：一条和演示里已有的地址相同（标「已有」），一条地址不合规 */
export const demoCcSwitch: CcSwitchScan = {
  found: true,
  items: [
    {
      ref: 'claude:relay-a',
      app: 'claude',
      name: '某中转站 A',
      protocol: 'anthropic',
      baseUrl: 'https://api.relay-a.example',
      keyHint: '3f9a',
      models: ['claude-sonnet-5-5', 'claude-opus-5-5'],
      exists: false,
      problem: null,
    },
    {
      ref: 'claude:deepseek',
      app: 'claude',
      name: 'DeepSeek',
      protocol: 'anthropic',
      baseUrl: 'https://api.deepseek.com/anthropic',
      keyHint: '88c1',
      models: ['deepseek-v4-pro'],
      exists: true,
      problem: null,
    },
    {
      ref: 'codex:relay-b',
      app: 'codex',
      name: '某中转站 B',
      protocol: 'responses',
      baseUrl: 'https://relay-b.example/v1',
      keyHint: 'a02e',
      models: ['gpt-6.2-sol'],
      exists: false,
      problem: null,
    },
    {
      ref: 'claude:plain',
      app: 'claude',
      name: '公司内网（明文）',
      protocol: 'anthropic',
      baseUrl: 'http://relay.example.com',
      keyHint: '71d0',
      models: [],
      exists: false,
      problem: '只有本机和内网地址可以用 http://，其他地址请用 https://',
    },
  ],
}
