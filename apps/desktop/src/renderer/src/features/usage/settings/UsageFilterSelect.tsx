import { Select } from '@/ui'
import { filterKeys, filterValue } from '../aggregate'

/** 自定义筛选和明细工具栏共用。保留日期范围变化后不在候选列表中的已选项。 */
export function UsageFilterSelect({
  keys,
  value,
  multiple,
  onChange,
  allLabel,
  format,
  ...props
}: {
  label: string
  className: string
  fitContent?: boolean
  keys: string[]
  value: string | string[] | undefined
  multiple: boolean
  onChange: (value?: string | string[]) => void
  allLabel: string
  format: (key: string) => string
}) {
  const selected = filterKeys(value)
  // 用前缀区分「全部」和未知账号（空串），原始键不依赖分隔符。
  const options = [
    { value: '', label: allLabel },
    ...Array.from(new Set([...keys, ...selected]), key => ({ value: ':' + key, label: format(key) })),
  ]
  if (multiple)
    return (
      <Select
        {...props}
        multiple
        allValue=""
        options={options}
        value={selected.map(key => ':' + key)}
        onChange={values => onChange(filterValue(values.map(v => v.slice(1))))}
      />
    )
  return (
    <Select
      {...props}
      options={options}
      value={selected.length ? ':' + selected[0] : ''}
      onChange={v => onChange(v ? v.slice(1) : undefined)}
    />
  )
}
