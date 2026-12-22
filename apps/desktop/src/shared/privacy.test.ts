import { describe, expect, it } from 'vitest'
import { DEFAULT_PRIVACY, hideText, isHidden, isSecretFile, levelHide, levelOf, parsePrivacyPatch } from './privacy'

const on = { ...DEFAULT_PRIVACY, on: true }

describe('藏不藏', () => {
  it('没开时都不藏；密钥、二维码开了就藏，关不掉', () => {
    expect(isHidden(DEFAULT_PRIVACY, 'secret')).toBe(false)
    const none = { ...on, hide: { ...levelHide('strict') } }
    for (const k of Object.keys(none.hide)) none.hide[k as keyof typeof none.hide] = false
    expect(isHidden(none, 'secret')).toBe(true)
    expect(isHidden(none, 'code')).toBe(true)
    expect(isHidden(none, 'account')).toBe(false)
  })
  it('标准档不藏对话名称和图片，严格档都藏；放行只管自己那一项', () => {
    expect([isHidden(on, 'titles'), isHidden(on, 'images'), isHidden(on, 'terminal')]).toEqual([false, false, true])
    expect(isHidden({ ...on, hide: levelHide('strict') }, 'titles')).toBe(true)
    const allowed = { ...on, allow: { terminal: true, browser: false } }
    expect([isHidden(allowed, 'terminal'), isHidden(allowed, 'browser')]).toEqual([false, true])
  })
  it('认出档位；自己改过的不算', () => {
    expect([levelOf(levelHide('standard')), levelOf(levelHide('strict'))]).toEqual(['standard', 'strict'])
    expect(levelOf({ ...levelHide('strict'), path: false })).toBe(null)
  })
})

describe('parsePrivacyPatch', () => {
  it('不认得的字段、错的类型丢掉', () => {
    expect(
      parsePrivacyPatch({ on: 1, auto: false, hide: { path: false, secret: false }, live: 'x', notice: 'a' }),
    ).toEqual({
      auto: false,
      hide: { path: false },
    })
    expect(() => parsePrivacyPatch(null)).toThrow()
  })
})

/** 只开路径 / 只看密钥 */
const only = (kind?: 'path' | 'account' | 'host') => ({
  ...on,
  hide: { ...on.hide, account: kind === 'account', host: kind === 'host', path: kind === 'path' },
})

describe('用户文件夹', () => {
  it.each([
    ['C:\\Users\\linxiao\\work\\a.ts', '~\\work\\a.ts'],
    ['"C:\\\\Users\\\\linxiao\\\\work"', '"~\\\\work"'],
    ['C:/Users/Lin Xiao/work', '~/work'],
    ['cd /c/Users/linxiao/work', 'cd ~/work'],
    ['/mnt/c/Users/linxiao', '~'],
    ['在 /Users/linxiao/a 和 /home/lin/b', '在 ~/a 和 ~/b'],
    ['PS D:\\Users\\99495\\AppData>', 'PS ~\\AppData>'],
    ['https://example.com/home/lin', 'https://example.com/home/lin'],
    ['src/Users/list.ts', 'src/Users/list.ts'],
    ['c:\\users\\zhangsan\\proj', '~\\proj'],
    ['~\\.claude\\projects\\C--Users-zhangsan-proj\\a.jsonl', '~\\.claude\\projects\\~-proj\\a.jsonl'],
    ['\\\\wsl.localhost\\Ubuntu\\home\\zhangsan\\a', '~\\a'],
    ['GET /users/42/posts', 'GET /users/42/posts'],
  ])('%s', (from, to) => expect(hideText(only('path'), from)).toBe(to))
})

describe('密钥', () => {
  it.each([
    ['用 sk-demo-7Hq2vN8xT4 试', '用 sk-•••• 试'],
    ['PAY_API_KEY=abcdefgh1234', 'PAY_API_KEY=••••'],
    ['Authorization: Bearer abcdefghijkl', 'Authorization: Bearer ••••'],
    ['mysql://shop:demo-pass@db/shop', 'mysql://shop:••••@db/shop'],
    ['https://a.com/cb?code=abc&x=1', 'https://a.com/cb?code=••••&x=1'],
    ['const key = getKey()', 'const key = getKey()'],
    ['POSTGRES_PASSWORD: example1234', 'POSTGRES_PASSWORD: ••••'],
    ['db:\n  password: supersecret\n  port: 1', 'db:\n  password: ••••\n  port: 1'],
    ['x-api-key: 9f8e7d6c5b4a', 'x-api-key: ••••'],
    ['DB_PASSWORD=abc123', 'DB_PASSWORD=••••'],
    ['PASSWORD=12345678901', 'PASSWORD=••••'],
    ['DB_PASS=supersecret123', 'DB_PASS=••••'],
    ['DB_PASSWORD="p(a)ssw0rd99"', 'DB_PASSWORD=••••'],
    ['mysql --password hunter22 -h db', 'mysql --password •••• -h db'],
    ['curl -u admin:s3cretpw https://a.com', 'curl -u admin:•••• https://a.com'],
    ['STRIPE sk_live_51Habcdefghij', 'STRIPE sk_live_••••'],
    ['gsk_abcdefghij1234', 'gsk_••••'],
    ['+' + 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'.repeat(2), '+••••'],
    // 普通代码、句子不动
    ['password: string', 'password: string'],
    ['token: string, key: value', 'token: string, key: value'],
    ['const pwd = process.cwd()', 'const pwd = process.cwd()'],
    ['PASSWORD=$DB_PASSWORD', 'PASSWORD=$DB_PASSWORD'],
    ['Basic knowledge of tokens; basic functionality', 'Basic knowledge of tokens; basic functionality'],
    ['bypass=true', 'bypass=true'],
    ['普通的一句话 https://example.com/a', '普通的一句话 https://example.com/a'],
  ])('%s', (from, to) => expect(hideText(only(), from)).toBe(to))
})

describe('邮箱和地址', () => {
  it.each([
    ['通知 lin.xiao@example.com。', '通知 ••••。'],
    ['deploy@203.0.113.24:22', '••••:22'],
    ['git@github.com:a/b.git', 'git@github.com:a/b.git'],
    ['react@18.3.1 @types/node@22.1.0', 'react@18.3.1 @types/node@22.1.0'],
  ])('%s', (from, to) => expect(hideText(only('account'), from)).toBe(to))
  it.each([
    ['来自 203.0.113.58 的登录', '来自 •••• 的登录'],
    ['http://127.0.0.1:5173', 'http://127.0.0.1:5173'],
    ['Chrome/146.0.7680.65 v10.0.26300', 'Chrome/146.0.7680.65 v10.0.26300'],
  ])('%s', (from, to) => expect(hideText(only('host'), from)).toBe(to))
})

it('hideText：没开原样；路径可以单独关', () => {
  const text = 'C:\\Users\\lin\\a sk-demo-7Hq2vN8xT4'
  expect(hideText(DEFAULT_PRIVACY, text)).toBe(text)
  expect(hideText(on, text)).toBe('~\\a sk-••••')
  expect(hideText({ ...on, hide: { ...on.hide, path: false } }, text)).toBe('C:\\Users\\lin\\a sk-••••')
})

it('isSecretFile', () => {
  expect(
    [
      'a/.env',
      'a\\.env.local',
      'x/server.key',
      '.npmrc',
      'prod.env',
      '.envrc',
      '.dev.vars',
      'secrets.prod.yaml',
      'service-account.json',
    ].every(isSecretFile),
  ).toBe(true)
  expect(
    ['src/env.ts', 'keys.ts', 'environment.md', 'vite.env.d.ts', 'env.d.ts', 'secret.test.ts'].some(isSecretFile),
  ).toBe(false)
})
