// 从 CC Switch 导入接口（docs/magpie-learn.md 第 3 条）：列出它里面配好的接口，勾选后一次导入。
// 已有（同协议、同地址）和地址不合规的不能勾；Key 由主进程直接从 CC Switch 读，界面只看到末 4 位
import { useEffect, useState } from 'react'
import { Button, cn } from '@/ui'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { tr, translateMessage } from '@/i18n/core'
import { importCcSwitch, scanCcSwitch } from '@/features/account/providers'
import type { CcSwitchItem, CcSwitchScan } from '../../../../../shared/types/providers'

const importable = (i: CcSwitchItem): boolean => !i.exists && !i.problem

/** 「从 CC Switch 导入…」按钮：本机没装 CC Switch 不显示 */
export function CcSwitchImportButton({ onDone }: { onDone(count: number): void }) {
  const [scan, setScan] = useState<CcSwitchScan | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let cancelled = false
    void scanCcSwitch()
      .then(s => !cancelled && setScan(s))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  if (!scan?.found) return null
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          // 打开时重读一次：CC Switch 里可能刚加过
          void scanCcSwitch()
            .then(setScan)
            .catch(() => {})
          setOpen(true)
        }}
      >
        {tr('ccSwitch.open')}
      </Button>
      {open && (
        <CcSwitchImportDialog
          scan={scan}
          close={count => {
            setOpen(false)
            if (count) onDone(count)
          }}
        />
      )}
    </>
  )
}

function CcSwitchImportDialog({ scan, close }: { scan: CcSwitchScan; close(count: number): void }) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(scan.items.filter(importable).map(i => i.ref)),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const chosen = scan.items.filter(i => importable(i) && picked.has(i.ref))
  return (
    <ConfirmDialog
      wide
      title={tr('ccSwitch.title')}
      confirmLabel={tr('ccSwitch.confirm', { n: chosen.length })}
      cancelLabel={tr('customApi.cancel')}
      confirmDisabled={chosen.length === 0}
      busy={busy}
      error={error}
      onCancel={() => close(0)}
      onConfirm={() => {
        setBusy(true)
        setError(null)
        importCcSwitch(chosen.map(i => i.ref))
          .then(close)
          .catch(e => setError(translateMessage((e as Error).message)))
          .finally(() => setBusy(false))
      }}
      description={
        <div className="flex flex-col gap-2">
          <p className="text-meta text-fg-muted">{tr('ccSwitch.intro', { n: scan.items.length })}</p>
          {scan.items.length === 0 ? (
            <p className="rounded-md border border-dashed border-line px-3 py-3 text-meta text-fg-muted">
              {tr('ccSwitch.none')}
            </p>
          ) : (
            <div className="max-h-80 overflow-y-auto rounded-lg border border-line-subtle">
              {scan.items.map(i => (
                <label
                  key={i.ref}
                  className={cn(
                    'flex items-center gap-2 border-t border-line-subtle px-3 py-2 first:border-t-0',
                    importable(i) ? 'hover:bg-hover' : 'opacity-60',
                  )}
                >
                  <input
                    type="checkbox"
                    disabled={!importable(i)}
                    checked={importable(i) && picked.has(i.ref)}
                    onChange={e =>
                      setPicked(prev => {
                        const next = new Set(prev)
                        if (e.target.checked) next.add(i.ref)
                        else next.delete(i.ref)
                        return next
                      })
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-list font-medium text-fg">{i.name}</span>
                    <span className="block truncate font-mono text-meta text-fg-muted" title={i.baseUrl}>
                      {i.baseUrl}
                      {i.keyHint ? ` · …${i.keyHint}` : ''}
                      {i.models.length ? ` · ${i.models.join(', ')}` : ''}
                    </span>
                    {i.problem && <span className="block text-meta text-warn">{translateMessage(i.problem)}</span>}
                  </span>
                  <span className="shrink-0 rounded-[5px] bg-subtle px-1.5 py-px text-label text-fg-muted">
                    {tr(`ccSwitch.app.${i.app}`)}
                  </span>
                  {i.exists && (
                    <span className="shrink-0 rounded-[5px] bg-subtle px-1.5 py-px text-label text-fg-muted">
                      {tr('ccSwitch.exists')}
                    </span>
                  )}
                </label>
              ))}
            </div>
          )}
          <p className="text-meta text-fg-faint">{tr('ccSwitch.note')}</p>
        </div>
      }
    />
  )
}
