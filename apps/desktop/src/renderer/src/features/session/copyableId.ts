import type { SessionRecord } from '@pixelsky/protocol'

/** 去掉远端会话的机器前缀（ssh-…~ / wsl-…~）：引擎认的是原来的 id */
export const withoutMachine = (id: string): string =>
  /^(ssh|wsl)-[a-f0-9-]+~/.test(id) ? id.slice(id.indexOf('~') + 1) : id

/**
 * 「复制会话 ID」复制的 id：引擎自己的会话 id（`claude --resume`、`codex resume` 用的那个）。
 * - 有 engineSessionId 就用它；
 * - Claude 没有时：引擎用的就是像素星空的对话 id（`--session-id`，去掉机器前缀）；
 * - 其它引擎（Codex 等自己定 id，oh-my-pi 用会话文件路径）发第一条消息前：没有可复制的，返回 null（菜单变灰）；
 * - 拿不到记录（演示模式）：用传进来的 id。
 */
export function copyableSessionId(
  record: Pick<SessionRecord, 'id' | 'engine' | 'engineSessionId'> | null | undefined,
  fallbackId: string,
): string | null {
  if (!record) return withoutMachine(fallbackId)
  if (record.engineSessionId) return withoutMachine(record.engineSessionId)
  return record.engine === 'claude' ? withoutMachine(record.id) : null
}
