// 查看器里的「发给 AI」（PDF、Office，docs/orca-learn.md ⑩、docs/ui/feature-gaps-batch2.md §2）：
// 按输入框附件的解析读成文字附件，放进当前会话的输入框
import { MAX_FILE_COUNT, type FileAttachment } from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import { updateFiles } from '@/features/session/attachments/drafts'
import { composerTarget, focusComposer } from '@/features/session/composerTarget'

/** 返回要提示的话（放进去了、没有会话、附件满了）；读不出来照常抛错 */
export async function attachToComposer(name: string, read: () => Promise<FileAttachment>): Promise<string> {
  const target = composerTarget()
  if (!target) return tr('editor.quote.noSession')
  const file = await read()
  let full = false
  await updateFiles(target.key, list => {
    full = list.length >= MAX_FILE_COUNT
    return full ? list : [...list, file]
  })
  if (full) return tr('composer.file.tooMany')
  focusComposer(target.key)
  return tr('pdfView.sent', { name })
}
