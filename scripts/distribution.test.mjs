import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { appRetention } from './app-retention.mjs'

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

test('桌面发行包不构建或下发已停用的内置命令行', () => {
  const read = path => readFileSync(new URL('../apps/desktop/' + path, import.meta.url), 'utf8')
  assert.equal(existsSync(new URL('../packages/cli/package.json', import.meta.url)), false)
  const { scripts } = JSON.parse(read('package.json'))
  for (const script of ['dist', 'dist:mac', 'dist:linux']) {
    assert.match(scripts[script], /^pnpm build:dist && electron-builder /)
  }
  for (const source of [...Object.values(scripts), read('electron-builder.yml'), read('build/after-pack.cjs')])
    assert.doesNotMatch(source, /@pixelsky\/cli|packages\/cli|pixel-cli|pixel\.mjs/)
})
