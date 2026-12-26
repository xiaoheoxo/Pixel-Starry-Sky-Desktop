// 用量汇总的纯函数（docs/ui/usage.md §6.2）：定义在 @pixelsky/protocol，引擎层（UsageStore）和界面演示模式用同一份规则。
export {
  averageFirstToken,
  cacheHitRate,
  costState,
  dimValue,
  emptyTotals,
  groupByDay,
  heatmapDays,
  mergeTotals,
  outputSpeed,
  successRate,
  listRecords,
  rangeWindow,
  summarize,
  toCsv,
  totalTokens,
  type CostState,
  type TimeWindow,
} from '@pixelsky/protocol'

/** 空串是旧记录的未知账号，只有 undefined 表示未筛选。 */
export function filterKeys(value: string | string[] | undefined): string[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value]
}

export function filterValue(keys: string[]): string | string[] | undefined {
  return keys.length > 1 ? keys : keys[0]
}
