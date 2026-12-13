import { describe, expect, it } from 'vitest'
import {
  GREP_TEXT_MAX,
  declarationLinesIn,
  definitionLanguage,
  definitionPatterns,
  escapeRegExp,
  identifierAt,
  isKeyword,
  nameColumn,
  packAlternatives,
  type DefinitionLanguage,
} from './definitionPatterns'

/** 一行是不是 name 的声明（和主进程逐行跑 JS RegExp 一样） */
const declares = (lang: DefinitionLanguage, name: string, line: string): boolean =>
  definitionPatterns(lang, name).some(p => new RegExp(p).test(line))

const expectDecl = (lang: DefinitionLanguage, name: string, yes: string[], no: string[]): void => {
  for (const line of yes) expect(declares(lang, name, line), `应认出：${line}`).toBe(true)
  for (const line of no) expect(declares(lang, name, line), `不应认出：${line}`).toBe(false)
}

describe('definitionLanguage', () => {
  it('按扩展名分语言，不认得的为 null', () => {
    expect(definitionLanguage('src/a.tsx')).toBe('js')
    expect(definitionLanguage('src/a.mjs')).toBe('js')
    expect(definitionLanguage('src/App.vue')).toBe('js')
    expect(definitionLanguage('pkg/a.pyi')).toBe('py')
    expect(definitionLanguage('cmd/main.go')).toBe('go')
    expect(definitionLanguage('src/lib.rs')).toBe('rust')
    expect(definitionLanguage('A.java')).toBe('jvm')
    expect(definitionLanguage('build.gradle.kts')).toBe('jvm')
    expect(definitionLanguage('README.md')).toBeNull()
    expect(definitionLanguage('style.css')).toBeNull()
  })
})

describe('definitionPatterns：ts / js', () => {
  it('函数、类、接口、类型、枚举', () => {
    expectDecl(
      'js',
      'useFiles',
      [
        'export function useFiles(ref: Ref) {',
        'export default async function useFiles() {',
        'function* useFiles() {',
        'export declare function useFiles(): void',
        'export class useFiles extends Base {',
        'export abstract class useFiles {',
        'interface useFiles {',
        'export type useFiles<T> = T[]',
        'export const enum useFiles {',
        'namespace useFiles {',
      ],
      [
        'const a = useFiles()',
        '  return useFiles(ref)',
        'import { useFiles } from "./store"',
        '// function useFiles() {',
        'function useFilesLater() {',
        'class XuseFiles {',
      ],
    )
  })
  it('const / let / var，带类型注解', () => {
    expectDecl(
      'js',
      'LIMIT',
      [
        'export const LIMIT = 3',
        'let LIMIT: number = 3',
        'var LIMIT=1',
        'declare const LIMIT: number',
        '  let LIMIT!: string',
      ],
      ['LIMIT = 4', 'const LIMITS = 3', 'if (LIMIT === 3) {', 'const x = LIMIT'],
    )
  })
  it('方法、接口里的签名、带修饰词换行写参数的', () => {
    expectDecl(
      'js',
      'load',
      [
        '  load(id: string) {',
        '  async load(id: string): Promise<void> {',
        '  static load<T>(cb: () => void): T {',
        '  load(id: string): Promise<Store>',
        '  load?(): void',
        '  private async load(',
        '  get load() {',
      ],
      [
        '  load(id)',
        '  load(id);',
        '  this.load(id)',
        "  load('x', () => {",
        '  load(function () {',
        '  await load(id)',
        '  expect(load()).toBe(1)',
      ],
    )
  })
  it('类字段、对象属性是函数', () => {
    expectDecl(
      'js',
      'onClick',
      [
        '  onClick = (e: MouseEvent) => {',
        '  private onClick = async () => {',
        '  onClick: (e) => setOpen(true),',
        '  onClick: function () {',
        '  readonly onClick: Handler = e => {',
      ],
      ['  onClick = (a + b) * 2', '  onClick: true,', '  onClick={() => run()}', 'button.onClick = handler'],
    )
  })
  it('export { 名 }', () => {
    expectDecl(
      'js',
      'Store',
      ['export { Store }', 'export { a, Store as Default } from "./x"', 'export type { Store }'],
      ['export { StoreX }', 'import { Store } from "./x"'],
    )
  })
  it('名字里的 $ 转义：只认这个名字本身', () => {
    expectDecl(
      'js',
      '$store',
      ['const $store = writable(0)', 'function $store() {'],
      ['const xstore = 1', 'const store = 1'],
    )
    expectDecl('js', 'a$b', ['const a$b = 1'], ['const axb = 1', 'const a$bc = 1'])
  })
})

describe('definitionPatterns：python', () => {
  it('def / class / 模块顶层赋值', () => {
    expectDecl(
      'py',
      'load_config',
      [
        'def load_config(path):',
        '    async def load_config(self) -> None:',
        'class load_config(Base):',
        'load_config = make_loader()',
        'load_config: Callable = make_loader()',
      ],
      [
        '    load_config = 1',
        'load_config == other',
        'value = load_config()',
        'from x import load_config',
        'def load_config_v2():',
      ],
    )
  })
})

describe('definitionPatterns：go', () => {
  it('func、方法、type', () => {
    expectDecl(
      'go',
      'Serve',
      [
        'func Serve(addr string) error {',
        'func (s *Server) Serve(ctx context.Context) error {',
        'func Serve[T any](v T) {',
        'type Serve struct {',
        '\tServe interface {',
        'var Serve = newServe()',
      ],
      ['\treturn Serve(addr)', 'go Serve(addr)', 'func ServeHTTP(w http.ResponseWriter) {', '// func Serve('],
    )
  })
})

describe('definitionPatterns：rust', () => {
  it('fn、struct / enum / trait、macro', () => {
    expectDecl(
      'rust',
      'parse',
      [
        'pub fn parse(input: &str) -> Result<()> {',
        '    pub(crate) async fn parse(&self) {',
        'unsafe extern "C" fn parse() {}',
        'pub struct parse {',
        'enum parse {',
        'pub trait parse {',
        'macro_rules! parse {',
      ],
      ['    let x = parse(input);', 'use crate::parse;', 'fn parse_all() {', '// fn parse('],
    )
  })
})

describe('definitionPatterns：java / kotlin', () => {
  it('类、接口、Kotlin 的 data class / object / fun', () => {
    expectDecl(
      'jvm',
      'Repo',
      [
        'public class Repo {',
        'public final class Repo extends Base {',
        'interface Repo {',
        'data class Repo(val id: Int)',
        'sealed interface Repo',
        'object Repo {',
        'public record Repo(int id) {}',
        '@Entity class Repo',
      ],
      ['Repo repo = new Repo();', '// the class Repo', '    return new Repo(id);', 'class RepoImpl {'],
    )
  })
  it('方法签名、构造函数；调用不算', () => {
    expectDecl(
      'jvm',
      'save',
      [
        '    public void save(Item item) {',
        '    private static Map<String, List<Integer>> save(int a) {',
        '    String[] save()',
        '    override suspend fun save(item: Item): Boolean {',
        '    fun <T> List<T>.save(): Unit',
        '    fun String.save() = 1',
      ],
      [
        '        save(item);',
        '        return save(item);',
        '        repo.save(item);',
        '        throw new save();',
        '        ? save(a)',
        '        foo(a, save(b));',
        '        yield save(x);',
      ],
    )
    expectDecl('jvm', 'Repo', ['    public Repo(int id) {'], ['        Repo r = new Repo(1);'])
  })
  it('带类型参数、同一行有注解的方法', () => {
    expectDecl(
      'jvm',
      'requireNonNull',
      [
        '    public static <T> T requireNonNull(T obj) {',
        '    @Nullable public <T extends Item> List<? super T> requireNonNull() {',
      ],
      ['        return Objects.requireNonNull(obj);'],
    )
    expectDecl('jvm', 'toString', ['    @Override public String toString() {'], ['        a.toString();'])
  })
})

describe('definitionPatterns：长度和保留字', () => {
  it('每条都不超过 files:grep 的上限，40 个字的名字也一样', () => {
    const name = 'a'.repeat(40)
    for (const lang of ['js', 'py', 'go', 'rust', 'jvm'] as const) {
      const patterns = definitionPatterns(lang, name)
      expect(patterns.length).toBeGreaterThan(0)
      for (const p of patterns) {
        expect(p.length).toBeLessThanOrEqual(GREP_TEXT_MAX)
        expect(() => new RegExp(p)).not.toThrow()
      }
    }
  })
  it('长名字的声明照样认得（模式超长会被丢掉）', () => {
    const javaName = 'findAllByCustomerIdAndStatusOrderByCreatedAtDesc'
    expectDecl('jvm', javaName, [`    List<Order> ${javaName}(long id, String s);`], [`    repo.${javaName}(1, s);`])
    expectDecl('jvm', 'shouldThrowExceptionWhenInputIsNull', ['    void shouldThrowExceptionWhenInputIsNull() {'], [])
    const jsName = 'a'.repeat(70)
    expectDecl('js', jsName, [`export function ${jsName}() {`, `export interface ${jsName} {`], [`  ${jsName}()`])
  })
  it('空名字不找', () => {
    expect(definitionPatterns('js', '')).toEqual([])
  })
  it('保留字按文件的语言分：别的语言的保留字是普通名字', () => {
    expect(isKeyword('return', 'a.ts')).toBe(true)
    expect(isKeyword('def', 'a.py')).toBe(true)
    expect(isKeyword('mod', 'a.ts')).toBe(false)
    expect(isKeyword('mod', 'lib.rs')).toBe(true)
    expect(isKeyword('fn', 'main.go')).toBe(false)
    expect(isKeyword('delete', 'a.py')).toBe(false)
    expect(isKeyword('delete', 'a.ts')).toBe(true)
    expect(isKeyword('val', 'A.java')).toBe(false)
    expect(isKeyword('is', 'A.java')).toBe(false)
    expect(isKeyword('val', 'A.kt')).toBe(true)
    expect(isKeyword('return', 'README.md')).toBe(false)
  })
  it('packAlternatives：尽量拼成少几条，单条超长的丢掉', () => {
    expect(packAlternatives(['^a', '^b'], 20)).toEqual(['(?:^a|^b)'])
    expect(packAlternatives(['^aaaaaaaa', '^bbbbbbbb', '^c'], 16)).toEqual(['(?:^aaaaaaaa|^c)', '^bbbbbbbb'])
    expect(packAlternatives(['x'.repeat(30), '^b'], 20)).toEqual(['^b'])
  })
  it('escapeRegExp', () => {
    expect(escapeRegExp('a$b.c')).toBe('a\\$b\\.c')
  })
})

describe('identifierAt / nameColumn', () => {
  it('光标在名字中间、末尾都认；空白、数字不认', () => {
    const line = '  const total = sum(items) + 42'
    const at = line.indexOf('sum')
    expect(identifierAt(line, at + 1)).toEqual({ name: 'sum', from: at, to: at + 3 })
    expect(identifierAt(line, line.indexOf('sum') + 3)?.name).toBe('sum')
    expect(identifierAt(line, 0)).toBeNull()
    expect(identifierAt(line, line.indexOf('42'))).toBeNull()
    expect(identifierAt('let $el = 1', 5)?.name).toBe('$el')
    expect(identifierAt('名字 = 1', 1)?.name).toBe('名字')
  })
  it('名字在行里第一次整词出现的列', () => {
    expect(nameColumn('export function useFiles() {', 'useFiles')).toBe(17)
    expect(nameColumn('const useFilesX = useFiles', 'useFiles')).toBe(19)
    expect(nameColumn('nothing here', 'useFiles')).toBeNull()
  })
})

describe('declarationLinesIn', () => {
  it('当前文件里的声明行；注释、字符串里的不算', () => {
    const text = [
      'import { a } from "./a"', // 1
      '// function render() {}', // 2
      'const s = "function render() {"', // 3
      'export type Props = { a: number }', // 4
      'export function render(props: Props) {', // 5
      '  return render(props)', // 6
      '}', // 7
    ].join('\r\n')
    expect(declarationLinesIn(text, 'js', 'render')).toEqual([5])
    expect(declarationLinesIn(text, 'js', 'Props')).toEqual([4])
  })
  it('python 的 def 和顶层赋值', () => {
    const text = ['# def run():', 'def run():', '    run = 1', 'run = wrap(run)'].join('\n')
    expect(declarationLinesIn(text, 'py', 'run')).toEqual([2, 4])
  })
})
