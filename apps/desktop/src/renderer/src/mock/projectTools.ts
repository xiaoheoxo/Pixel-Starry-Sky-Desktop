import type { TaskState, EnvironmentState, ProjectCopy, RunTaskState } from '../../../shared/types/project-tools'
import type { BrowserIssueEntry, BrowserState } from '../../../shared/types/project-browser'
export const demoToolTasks: TaskState = {
  tasks: [
    {
      id: 'demo-task',
      projectId: 'demo',
      title: '检查工作区改动',
      note: '',
      status: 'in_progress',
      priority: 'normal',
      due: '',
      tags: [],
      order: 0,
      createdAt: 0,
      updatedAt: 0,
    },
  ],
  plans: [
    {
      sessionId: 'demo-plan',
      title: '当前会话计划',
      item: {
        id: 'demo-plan-item',
        kind: 'todo',
        status: 'completed',
        steps: [
          { text: '检查项目结构', status: 'completed' },
          { text: '完成界面调整', status: 'in_progress' },
          { text: '运行验证', status: 'pending' },
        ],
      },
    },
  ],
}
export const demoToolEnvironment: EnvironmentState = {
  projectId: 'demo',
  projectPath: 'D:/pixel-web',
  gitRoot: 'D:/pixel-web',
  branch: 'main',
  commit: 'a1b2c3d',
  dirty: false,
  checkedAt: 0,
  tools: ['git', 'node', 'pnpm'].map((name, i) => ({
    name,
    version: ['2.47.0', 'v22.14.0', '10.10.0'][i],
    path: name,
    expected: null,
    status: 'ready',
    checkedAt: 0,
  })),
  services: [
    {
      id: 'demo-service-dev',
      projectId: 'demo',
      workspacePath: 'D:/pixel-web',
      name: 'dev 服务',
      command: 'npm run dev',
      cwd: 'D:/pixel-web',
      port: 5173,
      healthUrl: 'http://localhost:5173/',
      envNames: [],
      autoStart: false,
      status: 'running',
      pid: 12840,
      output: [
        '> pixel-web@0.1.0 dev',
        '> vite',
        '',
        '  VITE v6.0.3  ready in 412 ms',
        '',
        '  ➜  Local:   http://localhost:5173/',
        '  ➜  Network: use --host to expose',
      ].join('\n'),
      error: null,
      exitCode: null,
      updatedAt: 0,
      health: 'healthy',
    },
  ],
  scripts: { dev: 'vite' },
}
export const demoToolCopies: ProjectCopy[] = [
  {
    id: 'demo-copy',
    projectId: 'demo',
    name: 'review-ui',
    path: 'D:/pixel-web-copies/review-ui',
    branch: 'pixelsky/review-ui',
    baseCommit: 'a1b2c3d',
    baseBranch: 'main',
    createdAt: 0,
    updatedAt: 0,
    dirty: false,
    changedCount: 0,
    ahead: 2,
    behind: 0,
    // 演示「已合并」标记和删除时一起删分支（docs/orca-learn.md 第四轮 18）
    merged: true,
    sessions: [],
    error: null,
  },
]
/** 演示用的元素截图（SVG 色块，真实的是 JPEG；只在演示界面当缩略图用） */
const demoShot = (fill: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="84" height="48"><rect width="84" height="48" fill="#eee"/><rect x="14" y="26" width="56" height="14" rx="3" fill="${fill}"/></svg>`)}`
const demoNote = (
  n: number,
  text: string,
  selector: string,
  label: string,
  element: string,
  fill: string,
): BrowserState['pages'][number]['annotations'][number] => ({
  id: `demo-note-${n}`,
  text,
  url: 'http://127.0.0.1:8330/',
  route: '/',
  selector,
  label,
  element,
  size: { width: 186, height: 36 },
  shot: demoShot(fill),
  shotSize: { width: 84, height: 48 },
})
export const demoToolBrowser: BrowserState = {
  scope: 'demo',
  activeId: 'demo-web',
  // 地址栏下拉的「最近」（docs/ui/browser-v2.md §3.1）
  recent: ['http://127.0.0.1:8330/', 'http://127.0.0.1:8330/settings', 'http://localhost:5173/login'],
  pages: [
    {
      id: 'demo-web',
      url: 'http://127.0.0.1:8330/',
      title: 'pixel-web',
      // 演示网页自己的图标（网页的颜色，不是界面的）
      favicon:
        "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Crect width='16' height='16' rx='4' fill='%234f46e5'/%3E%3C/svg%3E",
      loading: false,
      error: null,
      canBack: false,
      canForward: false,
      // 运行胶囊的浏览器项（docs/ui/panel-pill.md §8.1）：右栏没开浏览器时，输入框状态栏写「2 个错误」
      issues: {
        errors: 1,
        requests: 1,
        warnings: 1,
        last: [
          "TypeError: Cannot read properties of undefined (reading 'total') (http://127.0.0.1:8330/src/Checkout.tsx:42)",
          '404 http://127.0.0.1:8330/api/coupons',
        ],
      },
      // ⋯ 菜单和地址栏里的缩放（docs/ui/browser-v2.md §3.2）
      zoom: 1.1,
      annotations: [
        demoNote(
          1,
          '点击后没有加载状态，用户会连点，加 loading 并禁用。',
          'form.checkout .summary button.primary',
          'button.primary',
          '提交订单',
          '#2D6151',
        ),
        demoNote(2, '输入框太窄，放不下 8 位优惠码。', '.summary input.coupon', 'input.coupon', '优惠码', '#777872'),
        {
          ...demoNote(3, '合计字号再大一点，和运费区分开。', '.summary .total', 'div.total', '¥ 328.00', '#B97A36'),
          missing: true,
        },
      ],
    },
  ],
}

/** 控制台抽屉的演示明细（docs/ui/browser-v2.md §3.2）：和上面演示网页的 1 个错误、1 个失败请求、1 个警告对上 */
const DEMO_AT = Date.UTC(2026, 10, 17, 4, 4, 30)
export const demoToolBrowserIssues: BrowserIssueEntry[] = [
  {
    kind: 'warning',
    text: 'Warning: Each child in a list should have a unique "key" prop.',
    source: 'http://127.0.0.1:8330/src/CartList.tsx:18',
    at: DEMO_AT - 4000,
  },
  {
    kind: 'request',
    text: 'GET 404 http://127.0.0.1:8330/api/coupons',
    source: 'xhr',
    at: DEMO_AT,
  },
  {
    kind: 'error',
    text: "TypeError: Cannot read properties of undefined (reading 'total')",
    source: 'http://127.0.0.1:8330/src/Checkout.tsx:42',
    at: DEMO_AT + 1000,
  },
]

/** 左栏「任务」的演示数据（docs/ui/coding-tasks.md §4）：照示意图的三种文件 */
export const demoToolRunTasks: RunTaskState = {
  root: '/demo/pixel-web',
  truncated: false,
  groups: [
    {
      kind: 'npm',
      file: 'package.json',
      dir: '',
      manager: 'pnpm',
      tasks: [
        { name: 'dev', detail: 'vite', line: 6 },
        { name: 'build', detail: 'tsc -b && vite build', line: 7 },
        { name: 'lint', detail: 'eslint .', line: 8 },
        { name: 'test', detail: 'vitest run', line: 9 },
        { name: 'typecheck', detail: 'tsc --noEmit', line: 10 },
        { name: 'preview', detail: 'vite preview', line: 11 },
      ],
    },
    {
      kind: 'npm',
      file: 'apps/desktop/package.json',
      dir: 'apps/desktop',
      manager: 'pnpm',
      tasks: [
        { name: 'dev', detail: 'electron-vite dev', line: 5 },
        { name: 'build', detail: 'electron-vite build', line: 6 },
      ],
    },
    {
      kind: 'make',
      file: 'Makefile',
      dir: '',
      tasks: [
        { name: 'release', detail: '', line: 3 },
        { name: 'clean', detail: '', line: 7 },
      ],
    },
    {
      kind: 'cargo',
      file: 'src-tauri/Cargo.toml',
      dir: 'src-tauri',
      tasks: [
        { name: 'build', detail: 'cargo build', line: null },
        { name: 'check', detail: 'cargo check', line: null },
        { name: 'test', detail: 'cargo test', line: null },
        { name: 'run', detail: 'cargo run', line: null },
      ],
    },
    // Gradle（docs/ui/coding-tasks.md §9）：android/ 下一个构建，根项目 + :app
    {
      kind: 'gradle',
      file: 'android/build.gradle.kts',
      dir: 'android',
      gradle: {
        buildDir: 'android',
        project: ':',
        name: 'pixel-android',
        wrapper: true,
        stamp: 'demo0001',
        plugin: null,
        gradleVersion: '8.10',
        javaVersion: '17',
        properties: [
          { key: 'org.gradle.jvmargs', value: '-Xmx2048m -Dfile.encoding=UTF-8', line: 1, secret: false },
          { key: 'android.useAndroidX', value: 'true', line: 2, secret: false },
          { key: 'kotlin.code.style', value: 'official', line: 3, secret: false },
          { key: 'RELEASE_STORE_PASSWORD', value: '', line: 4, secret: true },
        ],
      },
      tasks: [
        { name: 'build', detail: '', line: null, category: 'build' },
        { name: 'clean', detail: '', line: null, category: 'build' },
        { name: 'assemble', detail: '', line: null, category: 'build' },
        { name: 'check', detail: '', line: null, category: 'verification' },
        { name: 'dependencies', detail: '', line: null, category: 'help' },
        { name: 'tasks', detail: '', line: null, category: 'help' },
      ],
    },
    {
      kind: 'gradle',
      file: 'android/app/build.gradle.kts',
      dir: 'android/app',
      gradle: {
        buildDir: 'android',
        project: ':app',
        name: ':app',
        wrapper: true,
        stamp: 'demo0001',
        plugin: 'Android',
        gradleVersion: null,
        javaVersion: null,
      },
      tasks: [
        { name: 'assembleDebug', detail: '', line: null, category: 'build' },
        { name: 'assembleRelease', detail: '', line: null, category: 'build' },
        { name: 'bundleRelease', detail: '', line: null, category: 'build' },
        { name: 'installDebug', detail: '', line: null, category: 'install' },
        { name: 'lint', detail: '', line: null, category: 'verification' },
        { name: 'testDebugUnitTest', detail: '', line: null, category: 'verification' },
        { name: 'syncWebAssets', detail: '把 dist/ 复制进 assets', line: 42, category: 'pixel' },
      ],
    },
  ],
}
