import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { appRetention } from './app-retention.mjs'
import { releaseTargets, TOOLS, triple } from '../packages/cli/scripts/tools.mjs'

const version = n => ({ file: `pixelsky-0.1.${n}.apk`, sha256: String(n).repeat(64), size: 100 })
const [a, b, c] = [1, 2, 3].map(version)
const raw = entry => (entry ? '+' + JSON.stringify(entry, null, 2) : '')
const snapshot = (current, previous, files) => [raw(current), raw(previous), ...files, ''].join('\0')

test('首次发布、A 到 B、回退 A 后发布 C、重试 C 都保留正确的备用包', () => {
  const first = appRetention(snapshot(null, null, []), a)
  assert.equal(first.backup, false)
  assert.deepEqual(first.remove, [])
  const second = appRetention(snapshot(a, null, [a.file]), b)
  assert.equal(second.backup, true)
  assert.deepEqual(second.remove, [])
  const third = appRetention(snapshot(a, a, [a.file, b.file, 'personal.apk', 'pixelsky-9.9.9.apk.part']), c)
  assert.equal(third.backup, true)
  assert.deepEqual(third.remove, [b.file])
  const retry = appRetention(snapshot(c, a, [a.file, b.file, c.file]), c)
  assert.equal(retry.backup, false)
  assert.deepEqual(retry.remove, [b.file])
  assert.notDeepEqual(third.guards, retry.guards)
})

test('清单、文件不完整时不清理，不覆盖同名不同内容的已发布包', () => {
  for (const data of [
    snapshot(null, a, [a.file, b.file]),
    snapshot(a, { file: '../a.apk' }, [a.file, b.file]),
    snapshot(a, b, [b.file]),
    snapshot(a, b, [a.file, 'pixelsky-0.0.1.apk']),
    '+{\0\0' + b.file + '\0',
  ]) {
    assert.deepEqual(appRetention(data, c).remove, [])
  }
  assert.throws(() => appRetention('+incomplete', b), /没有读完/)
  assert.throws(() => appRetention('unexpected\0\0', b), /没有读完/)
  assert.throws(() => appRetention('+incomplete\0', b), /没有读完/)
  assert.throws(() => appRetention(snapshot(b, a, [a.file, b.file]), { ...a, sha256: b.sha256 }), /同名 APK/)
})

test('桌面打包先准备本平台和远端 Linux 搜索工具，每个下载目标都有固定校验值', () => {
  const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
  const { scripts } = read('../apps/desktop/package.json')
  const lock = read('../packages/cli/tools.lock.json')
  for (const [script, platform, own] of [
    ['dist', 'win32', ['win32-x64']],
    ['dist:mac', 'darwin', ['darwin-x64', 'darwin-arm64']],
    ['dist:linux', 'linux', []],
  ]) {
    assert.match(scripts[script], /^pnpm build:dist && electron-builder /)
    assert.deepEqual(releaseTargets(platform), [...own, 'linux-x64', 'linux-arm64'])
    for (const target of releaseTargets(platform)) {
      const t = triple(target)
      for (const tool of Object.values(TOOLS))
        assert.match(lock[tool.asset(tool.version, t.triple, t.ext)], /^[a-f0-9]{64}$/)
    }
  }
  assert.match(scripts['build:dist'], /tools\.mjs --release && pnpm build$/)
})

test('缓存按工具补齐，缺许可时离线重试和打包都要失败', async t => {
  const scratch = fileURLToPath(new URL('../scratch/', import.meta.url))
  mkdirSync(scratch, { recursive: true })
  const root = mkdtempSync(join(scratch, new Date().toISOString().slice(0, 10) + '-tools-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  function copy(path) {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    copyFileSync(new URL('../' + path, import.meta.url), file)
    return file
  }
  const script = copy('packages/cli/scripts/tools.mjs')
  const afterPack = createRequire(import.meta.url)(copy('apps/desktop/build/after-pack.cjs')).default
  const pack = () => afterPack({ appOutDir: join(root, 'out'), electronPlatformName: 'win32', arch: 1 })
  const offline = () =>
    spawnSync(process.execPath, [script, '--targets', 'win32-x64'], {
      env: { ...process.env, PIXELSKY_TOOLS_MIRROR: 'offline', TEMP: root, TMP: root, TMPDIR: root },
      encoding: 'utf8',
      windowsHide: true,
    })
  const win = join(root, 'packages/cli/vendor/win32-x64')
  mkdirSync(join(win, 'licenses'), { recursive: true })
  writeFileSync(join(win, 'rg.exe'), 'rg')
  writeFileSync(join(win, 'licenses/rg-LICENSE-MIT.txt'), 'MIT')
  assert.match(offline().stderr, /准备 win32-x64 的 fd 失败/)
  writeFileSync(join(win, 'fd.exe'), 'fd')
  const license = join(win, 'licenses/fd-LICENSE-MIT.txt')
  writeFileSync(license, '')
  assert.match(offline().stderr, /准备 win32-x64 的 fd 失败/)
  await assert.rejects(pack(), /缺少随包的 fd/)
  writeFileSync(license, 'MIT')
  assert.equal(offline().status, 0)
  const linux = join(root, 'packages/cli/vendor/linux-x64')
  mkdirSync(linux, { recursive: true })
  for (const name of ['rg', 'fd']) writeFileSync(join(linux, name), name)
  await assert.rejects(pack(), /缺少给远程机器用的 Linux 版/)
})
