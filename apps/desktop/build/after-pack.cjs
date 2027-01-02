// macOS 的 node-pty 需要可执行的 spawn-helper。
const { chmodSync, existsSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const app = readdirSync(context.appOutDir).find(name => name.endsWith('.app'))
  if (!app) throw new Error('没找到 .app：' + context.appOutDir)
  const resources = join(context.appOutDir, app, 'Contents/Resources')
  const prebuilds = join(resources, 'app.asar.unpacked/node_modules/node-pty/prebuilds')
  if (!existsSync(prebuilds)) throw new Error('没找到 node-pty 的预编译文件：' + prebuilds)
  for (const dir of readdirSync(prebuilds)) {
    const helper = join(prebuilds, dir, 'spawn-helper')
    if (existsSync(helper)) chmodSync(helper, 0o755)
  }
}
