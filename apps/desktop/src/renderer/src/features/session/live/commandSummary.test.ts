import { describe, expect, it } from 'vitest'
import { summarizeCommand } from './commandSummary'

describe('summarizeCommand', () => {
  it('prefers explicit description when present', () => {
    expect(summarizeCommand('git status', 'check workspace status')).toBe('check workspace status')
  })

  it('extracts search pattern from rg and combines with git status', () => {
    const cmd =
      "rg -n 'foo|bar' 'C:\\Users\\test\\MEMORY.md' | Select-Object -First 14; git status --short --branch; git branch -vv"
    expect(summarizeCommand(cmd)).toBe('search "foo|bar" and check git status')
  })

  it('strips git -c flags and extracts grep keyword or cat-file hash', () => {
    expect(summarizeCommand('git -c core.quotepath=false grep -n "OmniSequence" src/')).toBe('search "OmniSequence"')
    expect(summarizeCommand('git -c core.quotepath=false cat-file -p 19012ccba6ed')).toBe(
      'read git object 19012ccba6ed',
    )
  })

  it('strips PowerShell variable assignments before summarizing git fetch', () => {
    const cmd =
      "$remoteHead = '54b5d6f09ed6'; git fetch --no-tags origin refs/heads/main; if ($LASTEXITCODE -eq 0) { git rev-list --left-right --count HEAD...FETCH_HEAD }"
    expect(summarizeCommand(cmd)).toBe('fetch remote updates and compare commits')
  })

  it('summarizes git ls-remote and vitest commands', () => {
    expect(summarizeCommand('git ls-remote --heads origin')).toBe('check remote heads')
    expect(summarizeCommand('pnpm --filter @pixelsky/desktop exec vitest run foo.test.ts')).toBe('run unit tests')
  })

  it('avoids leaking shell loop variables, %cs format, and regex escapes', () => {
    expect(summarizeCommand('for f in a b; do cat $f; done')).toBe('read files')
    expect(summarizeCommand('rg -n "fontNoMatch\\|NoMatchingFont" catalog.ts')).toBe(
      'search "fontNoMatch|NoMatchingFont"',
    )
    expect(summarizeCommand('git show --format=%cs ${rev}:$base')).toBe('inspect commit')
  })

  it('keeps unrecognised segments verbatim instead of dropping them', () => {
    expect(summarizeCommand('git status; rm -rf src')).toBe('check git status and rm -rf src')
    expect(summarizeCommand('git status; git diff; git log; rm -rf src')).toBe(
      'check git status and rm -rf src and more',
    )
    expect(summarizeCommand('cd apps/desktop && pnpm test')).toBe('run unit tests')
    expect(summarizeCommand('pnpm install')).toBe('pnpm install')
  })

  it('does not label mutating commands as reads, checks or builds', () => {
    expect(summarizeCommand('rm -rf dist')).toBe('rm -rf dist')
    expect(summarizeCommand('rm -rf test')).toBe('rm -rf test')
    expect(summarizeCommand('git branch -D main')).toBe('run git branch')
    expect(summarizeCommand('git remote add origin https://example.com/a.git')).toBe('run git remote')
    expect(summarizeCommand('git checkout -- src/a.ts')).toBe('run git checkout')
    expect(summarizeCommand('git checkout feat/x')).toBe('switch git branch')
    expect(summarizeCommand("sed -i 's/a/b/' f.ts")).toBe("sed -i 's/a/b/' f.ts")
    expect(summarizeCommand('find . -name "*.log" -delete')).toBe('find . -name "*.log" -delete')
    expect(summarizeCommand('node -e "fs.rmSync(1)"')).toBe('node -e "fs.rmSync(1)"')
  })

  it('treats pipes into other commands, file redirects and command substitution as unrecognised', () => {
    expect(summarizeCommand('cat list.txt | xargs rm')).toBe('cat list.txt | xargs rm')
    expect(summarizeCommand('cat a.txt > b.txt')).toBe('cat a.txt > b.txt')
    expect(summarizeCommand('cat a.txt 2>/dev/null')).toBe('read a.txt')
    expect(summarizeCommand('git log --oneline | head -5')).toBe('check commit history')
    expect(summarizeCommand('x=$(rm -rf a); git status')).toBe('x=$(rm -rf a) and check git status')
  })
})
