import { describe, expect, it } from 'vitest'
import { checkPack, type ExtensionEntry, type ExtPackFiles } from '@pixelsky/protocol'
import {
  argToInput,
  checkProblems,
  describeProblems,
  draftOf,
  isLocalPath,
  packFiles,
  removeArg,
  runsCommand,
  skillLocalPaths,
  slugOf,
  type SubmitDraft,
} from './model'

const entry = (patch: Partial<ExtensionEntry> = {}): ExtensionEntry => ({
  id: 'e1',
  kind: 'mcp',
  name: 'GitHub Issues',
  description: '读写 GitHub issue',
  scope: { kind: 'global' },
  enabled: true,
  origin: 'managed',
  source: { kind: 'git', location: 'https://github.com/acme/gh-mcp.git' },
  components: [],
  mcp: {
    type: 'stdio',
    command: 'C:\\Program Files\\nodejs\\npx.cmd',
    args: ['-y', '@acme/gh-mcp@1.2.3', '--root', 'D:\\work\\repo'],
    env: { GITHUB_TOKEN: 'ghp_realsecretvalue1234567890abcdefghij' },
  },
  ...patch,
})

/** 和商店同一套检查：内存里的文件 → checkPack，只看会被拒的 */
function rejects(files: Record<string, string>): string[] {
  const enc = new TextEncoder()
  const data = new Map(Object.entries(files).map(([p, t]) => [p, enc.encode(t)]))
  const pack: ExtPackFiles = {
    entries: [...data.keys()].sort().map(path => ({ path, size: data.get(path)!.length, kind: 'file' as const })),
    truncated: false,
    stat: p => data.get(p)?.length ?? null,
    read: (p, max) => data.get(p)?.subarray(0, max) ?? null,
  }
  return checkPack(pack, { source: 'folder', grammar: [] })
    .issues.filter(i => i.severity === 'error' || i.upload === 'reject')
    .map(i => `${i.code} ${i.message.zh}`)
}

const describe1 = (d: SubmitDraft): SubmitDraft => ({
  ...d,
  inputs: d.inputs.map(x => ({ ...x, description: `${x.name} 的值` })),
})

describe('提交到市场：MCP 草稿', () => {
  it('环境变量、请求头只留名字；命令换成 npx；来源用 Git 地址', () => {
    const d = draftOf(entry())
    expect(d.command).toBe('npx')
    expect(d.inputs).toEqual([{ name: 'GITHUB_TOKEN', description: '', secret: true, required: true }])
    expect(JSON.stringify(d)).not.toContain('ghp_')
    expect(d.source).toBe('https://github.com/acme/gh-mcp')
    const http = draftOf(
      entry({
        mcp: {
          type: 'http',
          url: 'https://api.acme.dev/mcp',
          headers: { Authorization: 'Bearer abc', 'x-api-key': 'k' },
        },
      }),
    )
    expect(http.headers).toEqual({ Authorization: 'Bearer ${AUTHORIZATION}', 'x-api-key': '${X_API_KEY}' })
    expect(http.inputs.map(x => x.name)).toEqual(['AUTHORIZATION', 'X_API_KEY'])
    expect(runsCommand(http)).toBeNull()
  })

  it('认出本机路径，可以改成要填的值或删掉', () => {
    expect(['D:\\work', '/home/me/x', '~/x', '\\\\srv\\share', '--root=C:\\a'].every(isLocalPath)).toBe(true)
    expect(['-y', '@acme/x@1.0.0', 'https://a.b/c', '/c', '--port=3000'].some(isLocalPath)).toBe(false)
    const d = draftOf(entry())
    expect(checkProblems(d).filter(p => p.arg === 3)).toHaveLength(1)
    const asInput = argToInput(d, 3)
    expect(asInput.args[3]).toBe('${LOCAL_PATH}')
    expect(asInput.inputs.at(-1)).toMatchObject({ name: 'LOCAL_PATH', secret: false })
    expect(argToInput({ ...d, args: ['--root=C:\\a'] }, 0).args[0]).toBe('--root=${ROOT}')
    expect(removeArg(d, 3).args).toEqual(['-y', '@acme/gh-mcp@1.2.3', '--root'])
    expect(checkProblems(asInput)).toEqual([])
  })

  it('没写死版本、没有来源、参数里有密钥都拦', () => {
    const d = {
      ...removeArg(draftOf(entry()), 3),
      args: ['-y', '@acme/gh-mcp', '--key=sk-proj-abcdefghijklmnopqrstuvwxyz0123'],
    }
    const texts = checkProblems({ ...d, source: '' }).map(p => p.text)
    expect(texts.some(t => t.includes('版本要写死'))).toBe(true)
    expect(texts.some(t => t.includes('源码地址'))).toBe(true)
    expect(texts.some(t => t.includes('密钥'))).toBe(true)
  })

  it('说明这一步：要填的值都要写说明；不是 MIT 要贴全文；id 合格', () => {
    const d = argToInput(draftOf(entry()), 3)
    expect(
      describeProblems(d, 'acme')
        .map(p => p.text)
        .join(),
    ).toContain('GITHUB_TOKEN')
    const ok = describe1(d)
    expect(describeProblems(ok, 'acme')).toEqual([])
    expect(describeProblems({ ...ok, license: 'Apache-2.0' }, 'acme')).toHaveLength(1)
    expect(describeProblems({ ...ok, slug: '-x' }, 'acme')).toHaveLength(1)
    expect(slugOf('GitHub Issues!')).toBe('github-issues')
  })

  it('拼出来的包过得了商店检查', () => {
    const d = describe1(argToInput(draftOf(entry()), 3))
    const files = packFiles(d, 'acme', 2026)
    expect(Object.keys(files).sort()).toEqual(['LICENSE', 'README.md', 'pixelsky-extension.json'])
    expect(JSON.parse(files['pixelsky-extension.json'])).toMatchObject({
      id: 'acme.github-issues',
      publisher: 'acme',
      repository: 'https://github.com/acme/gh-mcp',
      contributes: {
        mcpServers: [{ name: 'github-issues', command: 'npx', source: 'https://github.com/acme/gh-mcp' }],
      },
    })
    expect(files.LICENSE).toContain('Copyright (c) 2026 acme')
    expect(rejects(files)).toEqual([])
  })
})

describe('提交到市场：技能', () => {
  const skill = entry({ kind: 'skill', name: 'Review Helper', mcp: undefined })
  const files = {
    files: [
      { path: 'SKILL.md', text: '---\nname: review-helper\ndescription: 帮你审代码\n---\n\n先读 D:\\work\\notes.md' },
      { path: 'docs/more.md', text: '更多' },
    ],
    skipped: ['run.sh'],
  }

  it('文件夹里的 .md 放进 skills/<id>/，本机路径只提示', () => {
    const d = draftOf(skill, files)
    expect(d.kind).toBe('skill')
    expect(d.skipped).toEqual(['run.sh'])
    expect(skillLocalPaths(d)).toEqual(['SKILL.md'])
    expect(checkProblems(d)).toEqual([])
    const packed = packFiles(d, 'acme', 2026)
    expect(Object.keys(packed).sort()).toEqual([
      'LICENSE',
      'README.md',
      'pixelsky-extension.json',
      'skills/review-helper/SKILL.md',
      'skills/review-helper/docs/more.md',
    ])
    expect(rejects(packed)).toEqual([])
  })

  it('没有 SKILL.md、正文里有密钥的拦', () => {
    expect(checkProblems(draftOf(skill, { files: [], skipped: [] }))).toHaveLength(1)
    const leaked = draftOf(skill, {
      files: [
        {
          path: 'SKILL.md',
          text: '---\nname: a\ndescription: b\n---\nOPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz0123',
        },
      ],
      skipped: [],
    })
    expect(
      checkProblems(leaked)
        .map(p => p.text)
        .join(),
    ).toContain('SKILL.md')
  })
})
