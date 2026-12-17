// 云端 / 本机模型的上下文窗口、Codex 自动压缩、上下文按钮里的入口（GitHub #20，docs/ui/context-settings-branch-switch.md §2）
export const contextMessages = {
  'contextWindow.label': { zh: '上下文窗口', en: 'Context window' },
  'contextWindow.of': { zh: '{model} 的上下文窗口', en: 'Context window for {model}' },
  'contextWindow.auto': { zh: '自动', en: 'Auto' },
  'contextWindow.customTitle': { zh: '自定义 API 的模型', en: 'Custom API models' },
  'contextWindow.customHint': {
    zh: '和「自定义 API」里接口配置的上下文窗口是同一个值，改哪边都一样。留空用引擎自己知道的大小。',
    en: 'Same value as the context window in the custom API settings; editing either place changes both. Leave empty to use the engine’s own value.',
  },
  'contextWindow.platformTitle': { zh: '上下文窗口', en: 'Context windows' },
  'contextWindow.engineTitle': { zh: '模型的上下文窗口', en: 'Model context windows' },
  'contextWindow.engineHint': {
    zh: '用自己的账号时，每个模型的上下文窗口，如 1M、200K；留空用 {engine} 自己知道的大小。比模型实际支持的大，请求会出错。',
    en: "Context window per model when using your own account, e.g. 1M or 200K. Leave empty to use {engine}'s own value. Larger than the model really supports and requests fail.",
  },
  'contextWindow.noModels': {
    zh: '{engine} 还没报告模型列表，检测成功后显示。',
    en: "{engine} hasn't reported its models yet. They appear after detection succeeds.",
  },
  'contextWindow.pixelCompactHint': {
    zh: '占用到窗口的这个比例就压缩（一轮中途发请求前、一轮结束时都会检查）；像素星空自己的规则（离窗口还剩约 16K）先到时照旧按它。窗口按模型定，不知道窗口的模型不受这里影响。改了以后下一条消息生效。',
    en: "Compacts when usage reaches this share of the window (checked before each request mid-turn and when a turn ends). If Pixel Starry Sky's own rule (about 16K before the window) comes first, it still applies. The window depends on the model; models with an unknown window are not affected. Takes effect from the next message.",
  },
  'contextWindow.agyCompactHint': {
    zh: 'Antigravity 自己固定在约 256K 时压缩，不能改；选了比例后，一轮结束时用量到了窗口的这个比例，下一条消息前先替你发一次 /compact。窗口由 Antigravity 报告。',
    en: 'Antigravity compacts on its own at about 256K and that cannot be changed. With a percentage set, when a turn ends at or above that share of the window, /compact is sent for you before the next message. The window is reported by Antigravity.',
  },
  'contextWindow.codexCompactHint': {
    zh: 'Codex 按「窗口 × 这个比例」算出压缩的位置；窗口依次取这里填的、Codex 报过的、内置价格表里的，都不知道时由 Codex 自己决定。对 Codex 的所有会话生效（云端、本机、自定义 API）。',
    en: 'Codex compacts at window × this percentage. The window comes from what you set here, then what Codex reported, then the built-in price table; when none is known Codex decides. Applies to all Codex conversations (cloud, own account, custom API).',
  },
  'contextWindow.settings': { zh: '上下文设置…', en: 'Context settings…' },
  // 自定义自动压缩触发点（docs/ui/compact-threshold-custom.md）
  'contextWindow.compactCustom': { zh: '自定义…', en: 'Custom…' },
  'contextWindow.compactUnit': { zh: '单位', en: 'Unit' },
  'contextWindow.compactUnitTokens': { zh: 'token 数', en: 'Tokens' },
  'contextWindow.compactUnitPct': { zh: '比例', en: 'Percent' },
  'contextWindow.compactTokensLabel': { zh: '自动压缩的 token 数', en: 'Compaction token count' },
  'contextWindow.compactPctLabel': { zh: '自动压缩的比例', en: 'Compaction percentage' },
  'contextWindow.compactPctRange': {
    zh: '比例填 10–95 的整数，没保存',
    en: 'Enter a whole number from 10 to 95. Not saved',
  },
  'contextWindow.compactTokensRange': {
    zh: 'token 数填 10K–10M，没保存',
    en: 'Enter 10K–10M tokens. Not saved',
  },
  'contextWindow.compactClaudeMin': {
    zh: 'Claude Code 最少 100K，小了它会忽略，没保存',
    en: 'Claude Code needs at least 100K and ignores smaller values. Not saved',
  },
  'contextWindow.compactTokensHint.codex': {
    zh: '用到这么多 token 时压缩；比模型窗口还大的模型由 Codex 自己决定。可以写 180k、1m。',
    en: 'Compacts at this many tokens; for models whose window is smaller, Codex decides. You can write 180k or 1m.',
  },
  'contextWindow.compactTokensHint.claude': {
    zh: 'Claude Code 把这个数当作压缩用的窗口，在末尾留出余量时压缩，所以会比这个数略早一点。最少 100K，可以写 180k、1m。',
    en: 'Claude Code treats this as the window for compaction and compacts with some room left, so a little before this number. At least 100K; you can write 180k or 1m.',
  },
  'contextWindow.compactTokensHint.pixel': {
    zh: '占用到这么多 token 就压缩（一轮中途、一轮结束时都会检查）；像素星空自己的规则先到时照旧按它。可以写 180k、1m。',
    en: "Compacts at this many tokens (checked mid-turn and when a turn ends); if Pixel Starry Sky's own rule comes first, it still applies. You can write 180k or 1m.",
  },
  'contextWindow.ompCompactHint': {
    zh: '只对像素星空打开的 oh-my-pi 生效，不改你自己的 ~/.omp 设置；设了以后你在 omp 里按模型设的阈值这里不用。改了以后下一条消息生效。',
    en: 'Only applies to oh-my-pi started by Pixel Starry Sky; your own ~/.omp settings are not changed. When set, per-model thresholds from your omp config are not used here. Takes effect from the next message.',
  },
  'contextWindow.compactTokensHint.omp': {
    zh: '用到这么多 token 时压缩（omp 自带的 compaction.thresholdTokens，会盖过比例）。可以写 180k、1m。',
    en: "Compacts at this many tokens (omp's own compaction.thresholdTokens, which overrides the percentage). You can write 180k or 1m.",
  },
  'contextWindow.compactTokensHint.antigravity': {
    zh: '一轮结束时用量到了这么多，下一条消息前先替你发一次 /compact。可以写 180k、1m。',
    en: 'When a turn ends at or above this many tokens, /compact is sent for you before the next message. You can write 180k or 1m.',
  },
} as const
