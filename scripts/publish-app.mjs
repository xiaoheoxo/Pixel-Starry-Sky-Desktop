// 把 build-app.mjs 打好的安卓包传到官网下载目录（docs/mobile-app.md §16.1）：
//   1. 核对本机 apps/app/build/dist/ 的 APK 和 latest.json 对得上（文件名、大小、sha256）；
//   2. APK 先传成 .part，在服务器上算 sha256 一致才改名；
//   3. 最后换 latest.json（也是先传 .part 再改名），App 和官网读到它时 APK 已经在了；
//   4. 保留当前和回退清单指向的 APK。缺清单或缺文件时跳过清理。
// 用法：PIXELSKY_DOWNLOAD_SSH=<用户@主机> node scripts/publish-app.mjs [--dry-run]
//   目录默认 /home/ubuntu/sub2api-miao/docs/pixelsky-download/app，可以用 PIXELSKY_DOWNLOAD_APP_DIR 改。
// 需要本机能免密 ssh / scp 到那台机器。目标 Linux 用 flock 串行切换清单。
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appRetention, inspectReleases } from './app-retention.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'apps', 'app', 'build', 'dist')
const host = process.env.PIXELSKY_DOWNLOAD_SSH
const dir = process.env.PIXELSKY_DOWNLOAD_APP_DIR ?? '/home/ubuntu/sub2api-miao/docs/pixelsky-download/app'
const dry = process.argv.includes('--dry-run')

const fail = msg => {
  console.error(msg)
  process.exit(1)
}
if (!host) fail('要设环境变量 PIXELSKY_DOWNLOAD_SSH（例如 root@服务器地址）')
if (!/^\/[\w./-]+$/.test(dir) || dir.includes('..')) fail(`目录不对：${dir}`)

const manifestFile = join(dist, 'latest.json')
if (!existsSync(manifestFile)) fail(`没有 ${manifestFile}，先跑 node scripts/build-app.mjs`)
const manifestBytes = readFileSync(manifestFile)
const m = JSON.parse(manifestBytes.toString('utf8'))
if (!/^[A-Za-z0-9._-]+\.apk$/.test(m.file ?? '')) fail(`latest.json 的 file 不对：${m.file}`)
if (!/^[0-9a-f]{64}$/.test(m.sha256 ?? '')) fail('latest.json 的 sha256 不对')
const apk = join(dist, m.file)
if (!existsSync(apk)) fail(`没有 ${apk}`)
const sha = createHash('sha256').update(readFileSync(apk)).digest('hex')
if (sha !== m.sha256 || statSync(apk).size !== m.size)
  fail('APK 和 latest.json 对不上（大小或 sha256），重新跑 build-app.mjs')

const run = (tool, args, cwd = root) =>
  new Promise((done, failed) => {
    if (dry) {
      console.log(`[dry-run] ${tool} ${args.join(' ')}`)
      return done('')
    }
    const child = spawn(tool, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    child.stdout.setEncoding('utf8').on('data', chunk => (out += chunk))
    child.on('error', failed)
    child.on('close', code => (code === 0 ? done(out) : failed(new Error(`${tool} 退出码 ${code}`))))
  })
const ssh = script => run('ssh', [host, script])
const q = s => `'${s.replaceAll("'", `'\\''`)}'`

console.log(`传 ${m.file}（${m.version} +${m.build}，${(m.size / 1048576).toFixed(1)} MB）→ ${host}:${dir}`)
const snapshot = await ssh(`mkdir -p ${q(dir)} && cd ${q(dir)} && ${inspectReleases}`)
const { backup, remove, guards } = appRetention(dry ? '\0\0' : snapshot, m)
// 并发发布各自上传，进入临界区后复核两份清单和上传内容，避免替换或清理另一轮的包。
const ticket = randomUUID()
const staged = `${ticket}.apk.part`
const metadata = `${ticket}.json.part`
const manifestHash = createHash('sha256').update(manifestBytes).digest('hex')
try {
  // 在 dist 里用相对文件名：Windows 的 scp 会把 "D:" 当成主机名
  await run('scp', [m.file, `${host}:${dir}/${staged}`], dist)
  await run('scp', ['latest.json', `${host}:${dir}/${metadata}`], dist)
  const swap = [
    ...guards,
    `printf '%s\\n' '${sha}  ${staged}' '${manifestHash}  ${metadata}' | sha256sum -c -`,
    `chmod 644 ${staged} ${metadata}`,
    `mv -f -- ${staged} ${q(m.file)}`,
    ...(backup ? ['cp -f latest.json latest.prev.json'] : []),
    `mv -f ${metadata} latest.json`,
    ...(remove.length ? [`rm -f -- ${remove.map(q).join(' ')}`] : []),
  ].join(' && ')
  await ssh(`cd ${q(dir)} && flock -n . sh -ec ${q(swap)}`)
} catch (error) {
  await ssh(`cd ${q(dir)} && rm -f -- ${staged} ${metadata}`).catch(() => {})
  throw error
}
console.log(dry ? '[dry-run] 结束' : `完成：https://pixelstarrysky.xyz/download/app/${m.file}`)
