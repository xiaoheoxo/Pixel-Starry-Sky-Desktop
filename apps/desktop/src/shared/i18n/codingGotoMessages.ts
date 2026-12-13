// 代码编辑器里跳定义、查引用（docs/ui/feature-gaps-batch2.md §3）
export const codingGotoMessages = {
  'coding.goto.definition': { zh: '转到定义', en: 'Go to definition' },
  'coding.goto.references': { zh: '查引用', en: 'Find references' },
  'coding.goto.notFound': { zh: '没找到「{name}」的定义', en: 'No definition found for “{name}”' },
  'coding.goto.noSymbol': { zh: '光标不在名字上', en: 'The cursor is not on a name' },
  'coding.goto.failed': { zh: '找定义失败：{message}', en: 'Could not find the definition: {message}' },
  'coding.goto.importNotFound': { zh: '没找到「{spec}」对应的文件', en: 'No file found for “{spec}”' },
  'coding.goto.pickerTitle': { zh: '{n} 处定义', en: '{n} definitions found' },
  'coding.goto.pickerLabel': { zh: '选一处定义打开', en: 'Choose a definition to open' },
} as const
