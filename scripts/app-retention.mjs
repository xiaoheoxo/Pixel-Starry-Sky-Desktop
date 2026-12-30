// 只清理由 build-app.mjs 生成、且两份清单都不再引用的包。回退后文件时间不代表版本顺序。
import { createHash } from 'node:crypto'

const apk = /^pixelsky-\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?\.apk$/

function manifest(raw) {
  if (!raw) return null
  try {
    const { file, size, sha256 } = JSON.parse(raw)
    if (
      typeof file === 'string' &&
      apk.test(file) &&
      Number.isSafeInteger(size) &&
      size > 0 &&
      typeof sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(sha256)
    )
      return { file, sha256 }
  } catch {
    // 清单不全时保留旧文件，等待人工核对。
  }
  return null
}

/** 远端以 NUL 分隔两个清单和目录中的包名，正文可能有换行。空缺和已损坏必须分开。 */
export const inspectReleases = [
  'for f in latest.json latest.prev.json; do if [ -f "$f" ]; then printf + && cat -- "$f" || exit 1; fi; printf "\\0"; done',
  'printf "%s\\0" pixelsky-*.apk',
].join(' && ')

export function appRetention(snapshot, next) {
  const [raw, old, ...files] = snapshot.split('\0')
  if (!files.length || files.pop() !== '' || [raw, old].some(value => value && !value.startsWith('+')))
    throw new Error('没有读完服务器上的版本清单')
  const current = manifest(raw.slice(1))
  const previous = manifest(old.slice(1))
  for (const entry of [current, previous]) {
    if (entry?.file === next.file && entry.sha256 !== next.sha256)
      throw new Error('同名 APK 已被清单引用且内容不同，请先升级版本号')
  }
  // 重试同一版时保留原来的回退目标。第一版、清单缺损或引用已丢失都不删除文件。
  const backup = !!current && current.file !== next.file && files.includes(current.file)
  const fallback = backup ? current : previous
  const safe =
    current && (!old || (previous && files.includes(previous.file))) && fallback && files.includes(current.file)
  const remove = safe ? files.filter(name => apk.test(name) && name !== next.file && name !== fallback.file) : []
  const guards = [raw, old].map((value, i) => {
    const file = i ? 'latest.prev.json' : 'latest.json'
    if (!value) return `[ ! -e ${file} ]`
    const hash = createHash('sha256').update(value.slice(1)).digest('hex')
    return `[ "$(sha256sum ${file})" = "${hash}  ${file}" ]`
  })
  return { backup, remove, guards }
}
