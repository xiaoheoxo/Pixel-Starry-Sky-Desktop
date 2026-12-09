// 用量 › 费用卡（docs/ui/usage-cost-card.md）：标签旁的「至少 / 估算」、点开的明细
export const usageCostCardMessages = {
  'usageCostCard.atLeast': { zh: '至少', en: 'At least' },
  'usageCostCard.atLeastTip': {
    zh: '{n} 条记录没有费用，实际花费只会更多',
    en: '{n} records have no cost, so the real total is higher',
  },
  'usageCostCard.estimate': { zh: '估算', en: 'Estimate' },
  'usageCostCard.estimateTip': {
    zh: '按官方价或引擎报告的估算值，不是实际扣费',
    en: 'Estimated from official prices or engine reports, not an actual charge',
  },
  'usageCostCard.open': { zh: '点开看费用明细', en: 'Show cost details' },
  'usageCostCard.title': { zh: '这段时间的费用', en: 'Cost for this period' },
  'usageCostCard.estimated': { zh: '估算', en: 'Estimated' },
  'usageCostCard.actual': { zh: '实扣（平台线路）', en: 'Charged (platform)' },
  'usageCostCard.missing': { zh: '没有费用', en: 'No cost recorded' },
  'usageCostCard.missingCount': { zh: '{n} 条', en: '{n}' },
  'usageCostCard.perDay': { zh: '日均（{n} 天）', en: 'Daily average ({n} days)' },
  'usageCostCard.topModels': { zh: '花得最多', en: 'Top models' },
  'usageCostCard.copy': { zh: '复制金额', en: 'Copy amount' },
  'usageCostCard.copied': { zh: '已复制', en: 'Copied' },
  'usageCostCard.showMissing': { zh: '只看没有费用的', en: 'Only records without cost' },
  'usageCostCard.byModel': { zh: '按模型分布', en: 'By model' },
} as const
