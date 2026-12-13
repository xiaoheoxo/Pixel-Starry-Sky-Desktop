// Markdown 预览里选文字批注（docs/ui/feature-gaps-batch2.md §1）：批注存成代码评论，保存、取消、删除沿用 review.*
export const mdAnnotateMessages = {
  'review.annotate.button': { zh: '批注', en: 'Annotate' },
  'review.annotate.hint': {
    zh: '批注选中的文字，和代码评论一起交给 AI',
    en: 'Annotate the selection. It is sent to AI together with your code comments.',
  },
  'review.annotate.noSession': { zh: '先打开一个对话', en: 'Open a conversation first' },
  'review.annotate.placeholder': {
    zh: '写下批注，回车保存，Shift+回车换行',
    en: 'Write a note. Enter to save, Shift+Enter for a new line.',
  },
  'review.annotate.dialog': { zh: '编辑批注', en: 'Edit annotation' },
  'review.annotate.mark': { zh: '已批注，点开修改或删除', en: 'Annotated. Click to edit or delete.' },
} as const
