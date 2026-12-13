import { describe, expect, it } from 'vitest'
import {
  dirOf,
  importCandidates,
  importSpecAt,
  importSpecs,
  importTail,
  matchesTail,
  pathStem,
  pickByTail,
  rankDefinitionHits,
} from './importPaths'

describe('importSpecAt：js', () => {
  it('from / import / require / import() 后面的字符串，光标在引号上也算', () => {
    const line = "import { a } from './store'"
    const at = line.indexOf('store')
    expect(importSpecAt(line, at, 'js')).toEqual({ spec: './store', from: line.indexOf('./'), to: line.length - 1 })
    expect(importSpecAt(line, line.length - 1, 'js')?.spec).toBe('./store')
    expect(importSpecAt("import './a.css'", 9, 'js')?.spec).toBe('./a.css')
    expect(importSpecAt("const x = require('../x')", 20, 'js')?.spec).toBe('../x')
    expect(importSpecAt("const m = await import('@/m')", 25, 'js')?.spec).toBe('@/m')
    expect(importSpecAt('export * from "./types"', 16, 'js')?.spec).toBe('./types')
  })
  it('别的字符串、名字上都不算', () => {
    expect(importSpecAt("const a = './store'", 13, 'js')).toBeNull()
    expect(importSpecAt("import { a } from './store'", 9, 'js')).toBeNull()
    expect(importSpecAt("t('a.b', './x')", 10, 'js')).toBeNull()
  })
})

describe('importSpecAt：python', () => {
  it('from 后面的模块名、import 后面的每个模块名', () => {
    const line = 'from .models.user import User'
    expect(importSpecAt(line, 8, 'py')).toEqual({ spec: '.models.user', from: 5, to: 17 })
    expect(importSpecAt(line, line.indexOf('User', 20), 'py')).toBeNull()
    const multi = 'import os.path, json as j  # json'
    expect(importSpecAt(multi, 8, 'py')?.spec).toBe('os.path')
    expect(importSpecAt(multi, multi.indexOf('json'), 'py')?.spec).toBe('json')
    expect(importSpecAt(multi, multi.lastIndexOf('json'), 'py')).toBeNull()
  })
})

describe('importSpecs', () => {
  it('js：所有 import 路径', () => {
    const text = "import a from './a'\nimport type { B } from \"@/b\"\nconst c = require('c')\nexport { d } from '../d'"
    expect(importSpecs(text, 'js')).toEqual(['./a', '@/b', 'c', '../d'])
  })
  it('python：from 和 import，去掉 as 和注释', () => {
    expect(importSpecs('from .a import b\nimport x.y as z, w  # q\n', 'py')).toEqual(['.a', 'x.y', 'w'])
  })
})

describe('importCandidates', () => {
  it('js 相对路径：原样、TS 对应的 .js、补扩展名、index.*', () => {
    const list = importCandidates('./store', 'src/features/a.ts', 'js')
    expect(list[0]).toBe('src/features/store')
    expect(list).toContain('src/features/store.ts')
    expect(list).toContain('src/features/store.tsx')
    expect(list).toContain('src/features/store/index.ts')
    expect(list.indexOf('src/features/store.ts')).toBeLessThan(list.indexOf('src/features/store/index.ts'))
    expect(importCandidates('../lib/x.js', 'src/a/b.ts', 'js').slice(0, 3)).toEqual([
      'src/lib/x.js',
      'src/lib/x.ts',
      'src/lib/x.tsx',
    ])
  })
  it('js：只写文件夹的只找 index；走出项目、包名没有候选', () => {
    expect(importCandidates('.', 'src/a.ts', 'js')).toEqual(
      ['index.ts', 'index.tsx', 'index.js', 'index.jsx', 'index.mjs', 'index.cjs'].map(n => 'src/' + n),
    )
    expect(importCandidates('../../x', 'src/a.ts', 'js')).toEqual([])
    expect(importCandidates('react', 'src/a.ts', 'js')).toEqual([])
  })
  it('js 别名：从项目根往下每层文件夹都当根试，文件夹的 index 也算（搜文件名搜不到 index）', () => {
    const list = importCandidates('@/ui', 'apps/d/src/features/x/a.tsx', 'js')
    expect(list[0]).toBe('ui')
    expect(list).toContain('apps/d/src/ui.tsx')
    expect(list).toContain('apps/d/src/ui/index.ts')
    expect(list).toContain('apps/d/src/features/x/ui.ts')
    expect(list.indexOf('apps/d/src/ui/index.ts')).toBeLessThan(list.indexOf('apps/d/src/features/ui.ts'))
    expect(list.indexOf('apps/d/src/ui.ts')).toBeLessThan(list.indexOf('apps/d/src/ui/index.ts'))
    expect(importCandidates('~/styles/a.css', '::1/src/b.ts', 'js')).toContain('::1/src/styles/a.css')
  })
  it('附加文件夹的前缀留着；根上的文件不多加 /', () => {
    expect(importCandidates('./b', '::1/a.ts', 'js')).toContain('::1/b.ts')
    expect(importCandidates('./b', 'a.ts', 'js')).toContain('b.ts')
    expect(dirOf('::1/a.ts')).toBe('::1/')
    expect(dirOf('a.ts')).toBe('')
  })
  it('python：相对按点数往上走，绝对的从项目根、src、同目录找', () => {
    expect(importCandidates('.models', 'app/api/views.py', 'py')).toEqual([
      'app/api/models.py',
      'app/api/models.pyi',
      'app/api/models/__init__.py',
    ])
    expect(importCandidates('..core.db', 'app/api/views.py', 'py')[0]).toBe('app/core/db.py')
    expect(importCandidates('.', 'app/api/views.py', 'py')).toEqual(['app/api/__init__.py'])
    const list = importCandidates('app.core', 'scripts/run.py', 'py')
    expect(list.slice(0, 3)).toEqual(['app/core.py', 'app/core.pyi', 'app/core/__init__.py'])
    expect(list).toContain('src/app/core.py')
    expect(list).toContain('scripts/app/core.py')
    // 子项目里的包：每层都试，__init__.py 也在候选里
    expect(importCandidates('pkg.sub', 'svc/api/pkg/main.py', 'py')).toContain('svc/api/pkg/sub/__init__.py')
  })
})

describe('importTail / matchesTail / pickByTail', () => {
  it('别名去掉前缀；相对路径、包名为 null', () => {
    expect(importTail('@/features/files/store', 'js')).toBe('features/files/store')
    expect(importTail('~/utils/a.ts', 'js')).toBe('utils/a')
    expect(importTail('src/lib', 'js')).toBe('src/lib')
    expect(importTail('./a', 'js')).toBeNull()
    expect(importTail('react', 'js')).toBeNull()
    expect(importTail('@pixelsky/protocol', 'js')).toBeNull()
    expect(importTail('app.core.db', 'py')).toBe('app/core/db')
    expect(importTail('.db', 'py')).toBeNull()
  })
  it('按尾巴挑文件：去掉扩展名、index、__init__ 后对上，挑离当前文件近的', () => {
    expect(pathStem('a/b/index.tsx')).toBe('a/b')
    expect(pathStem('a/b.d.ts')).toBe('a/b')
    expect(matchesTail('apps/x/src/features/files/store.ts', 'features/files/store')).toBe(true)
    expect(matchesTail('apps/x/src/features/files/store/index.ts', 'features/files/store')).toBe(true)
    expect(matchesTail('apps/x/src/features/files/mystore.ts', 'features/files/store')).toBe(false)
    expect(matchesTail('::1/app/core/__init__.py', 'app/core')).toBe(true)
    expect(
      pickByTail(
        ['other/features/x.ts', 'apps/a/src/features/x.ts', 'apps/a/src/features/y.ts'],
        'features/x',
        'apps/a/src/main.ts',
        'js',
      ),
    ).toBe('apps/a/src/features/x.ts')
    expect(pickByTail(['a/y.ts'], 'features/x', 'a/b.ts', 'js')).toBeNull()
  })
  it('同名的样式表、YAML 不算 import 的文件', () => {
    const paths = ['src/components/Button.css', 'src/components/Button.tsx']
    expect(pickByTail(paths, 'components/Button', 'src/App.tsx', 'js')).toBe('src/components/Button.tsx')
    expect(pickByTail(['logging.yaml'], 'logging', 'app/main.py', 'py')).toBeNull()
    expect(pickByTail(['logging.yaml', 'lib/logging.py'], 'logging', 'app/main.py', 'py')).toBe('lib/logging.py')
  })
})

describe('rankDefinitionHits', () => {
  it('被 import 的、同文件夹的排前面，其余按离得近；同档保持原顺序', () => {
    const hits = [
      { path: 'other/far/store.ts' },
      { path: 'src/features/sibling.ts' },
      { path: 'src/features/deep/thing.ts' },
      { path: 'src/lib/store.ts' },
      { path: 'src/aliased/files/index.ts' },
    ]
    const ranked = rankDefinitionHits(hits, 'src/features/a.ts', ['../lib/store', '@/aliased/files'], 'js')
    expect(ranked.map(h => h.path)).toEqual([
      'src/lib/store.ts',
      'src/aliased/files/index.ts',
      'src/features/sibling.ts',
      'src/features/deep/thing.ts',
      'other/far/store.ts',
    ])
  })
  it('python 的相对 import；不认得 import 的语言只按目录', () => {
    const hits = [{ path: 'app/util.py' }, { path: 'app/api/models.py' }]
    expect(rankDefinitionHits(hits, 'app/api/views.py', ['.models'], 'py')[0].path).toBe('app/api/models.py')
    expect(rankDefinitionHits([{ path: 'x/a.go' }, { path: 'cmd/b.go' }], 'cmd/main.go', [], null)[0].path).toBe(
      'cmd/b.go',
    )
  })
})
