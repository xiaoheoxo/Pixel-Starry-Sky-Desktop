import { describe, expect, it } from 'vitest'
import { parseProcTable, procTable } from '../src/proc-table'

describe('进程表快照', () => {
  it('每行 pid ppid [启动时间]；0 和没有都记 null，别的行跳过', () => {
    const table = parseProcTable('  12 3 134407469090589340\r\n 40   1\n7 0 0\n\nWARNING: x\n')
    expect([...table]).toEqual([
      [12, { ppid: 3, start: 134407469090589340 }],
      [40, { ppid: 1, start: null }],
      [7, { ppid: 0, start: null }],
    ])
  })

  it('读本机的进程表：有自己，父进程对得上', async () => {
    for (let i = 0; i < 150 && !procTable()?.procs.has(process.pid); i++) await new Promise(r => setTimeout(r, 100))
    expect(procTable()?.procs.get(process.pid)?.ppid).toBe(process.ppid)
  })
})
