import { useState } from 'react'
import { Bird, ChevronRight, CirclePlus, FileInput, FileOutput, MonitorSmartphone } from 'lucide-react'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { EngineIcon, useToast } from '@/ui'
import { tr, translateMessage } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { bridge } from '@/features/engine/store'
import { closeAuthDialog, openAuthDialog, type AuthDialogRequest } from './authDialogStore'
import { accountName, useAccounts, loadAccounts } from './accountsStore'
import { AccountAvatar, PlanTag } from './AccountsUI'

const actions = [
  ['browser', CirclePlus],
  ['import', FileInput],
  ['magpie', Bird],
  ['device', MonitorSmartphone],
  ['export', FileOutput],
] as const

export function AccountActions({ onUse }: Pick<AuthDialogRequest, 'onUse'>) {
  useI18n()
  const toast = useToast()
  const list = useAccounts('codex')
  const [useNew, setUseNew] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [magpie, setMagpie] = useState<string[] | null>(null)
  const [readingMagpie, setReadingMagpie] = useState(false)
  const [importingMagpie, setImportingMagpie] = useState<string | null>(null)
  const [selected, setSelected] = useState<string[]>(list?.current ? [list.current] : [])
  const [error, setError] = useState<string | null>(null)
  const [transferring, setTransferring] = useState(false)
  const busy = readingMagpie || transferring || importingMagpie !== null
  const accounts = list?.accounts ?? []
  const selectFirst = async (id?: string) => {
    if (id && useNew && onUse) await onUse(id)
  }
  const signIn = (method: 'browser' | 'device', magpieEmail?: string) =>
    openAuthDialog('chatgpt', {
      target: 'add',
      method,
      magpieEmail,
      onDone: id => void selectFirst(id).catch(err => toast(translateMessage(err.message))),
    })
  const readMagpie = async () => {
    if (!bridge || busy) return
    setReadingMagpie(true)
    setError(null)
    try {
      const emails = await bridge.magpieAccounts()
      if (emails) setMagpie(emails)
      else setError(tr('accounts.magpieError'))
    } catch {
      setError(tr('accounts.magpieError'))
    } finally {
      setReadingMagpie(false)
    }
  }
  const transfer = async (save: boolean) => {
    if (!bridge || busy) return
    setTransferring(true)
    setError(null)
    try {
      if (save) {
        if (!(await bridge.exportCodexAccounts(selected))) return
        toast(tr('accounts.exported'))
      } else {
        const result = await bridge.importCodexAccounts()
        if (!result) return
        const summary = tr('accounts.imported', {
          added: result.added.length,
          duplicate: result.duplicate,
          failed: result.failed,
        })
        if (result.added.length) {
          await loadAccounts('codex')
          await selectFirst(result.added[0])
        }
        if (result.failed || !result.added.length) {
          setError(summary + (result.failed ? '。' + tr('accounts.importFailed') : ''))
          return
        }
        toast(summary)
      }
      closeAuthDialog()
    } catch (err) {
      setError(translateMessage((err as Error).message))
    } finally {
      setTransferring(false)
    }
  }
  const importMagpie = async (email: string) => {
    if (!bridge || busy) return
    setImportingMagpie(email)
    setError(null)
    try {
      const result = await bridge.importMagpieAccounts([email])
      if (!result) return
      const summary = tr('accounts.imported', {
        added: result.added.length,
        duplicate: result.duplicate,
        failed: result.failed,
      })
      if (result.added.length) {
        await loadAccounts('codex')
        await selectFirst(result.added[0])
      }
      if (result.failed || !result.added.length) {
        setError(summary + (result.failed ? '。' + tr('accounts.importFailed') : ''))
        return
      }
      toast(summary)
      closeAuthDialog()
    } catch (err) {
      setError(translateMessage((err as Error).message))
    } finally {
      setImportingMagpie(null)
    }
  }
  const content = magpie ? (
    <>
      <p className="mb-3 text-meta text-warn">{tr('accounts.magpieImportWarning')}</p>
      {!magpie.length && <p>{tr('accounts.magpieEmpty')}</p>}
      {magpie.map(email => {
        const added = accounts.some(a => a.email?.trim().toLowerCase() === email)
        return (
          <button
            type="button"
            key={email}
            disabled={added || busy}
            className="flex w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-hover disabled:opacity-60"
            onClick={() => void importMagpie(email)}
          >
            <span className="min-w-0 flex-1 truncate" title={email}>
              {email}
            </span>
            <span className="text-meta">
              {added
                ? tr('accounts.added')
                : importingMagpie === email
                  ? tr('accounts.magpieImporting')
                  : tr('accounts.magpieImport')}
            </span>
          </button>
        )
      })}
    </>
  ) : exporting ? (
    <>
      <p className="mb-3 text-meta text-warn">{tr('accounts.exportWarning')}</p>
      {accounts.map(a => (
        <label key={a.id} className="flex cursor-pointer items-center gap-2 rounded-lg p-2 hover:bg-hover">
          <input
            type="checkbox"
            checked={selected.includes(a.id)}
            onChange={e => setSelected(e.target.checked ? [...selected, a.id] : selected.filter(id => id !== a.id))}
          />
          <AccountAvatar account={a} small />
          <span className="min-w-0 flex-1 truncate" title={a.email ?? undefined}>
            {accountName(a)}
          </span>
          <PlanTag engine="codex" plan={a.plan} />
        </label>
      ))}
    </>
  ) : (
    <>
      <div className="divide-y divide-line-subtle overflow-hidden rounded-lg border border-line">
        {actions.map(([action, Icon]) => (
          <button
            type="button"
            data-account-action={action}
            key={action}
            disabled={
              busy ||
              (action === 'export' && !accounts.length) ||
              (!bridge && (action === 'export' || action === 'import' || action === 'magpie'))
            }
            className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-hover disabled:opacity-50"
            onClick={() => {
              if (action === 'export') {
                setError(null)
                setExporting(true)
              } else if (action === 'import') void transfer(false)
              else if (action === 'magpie') void readMagpie()
              else signIn(action)
            }}
          >
            <Icon size={17} className="shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block text-ui font-medium text-fg">{tr(`accounts.${action}`)}</span>
              <span className="mt-0.5 block text-meta text-fg-muted">
                {action === 'magpie' && readingMagpie ? tr('accounts.magpieLoading') : tr(`accounts.${action}Hint`)}
              </span>
            </span>
            <ChevronRight size={14} className="shrink-0 text-fg-muted" />
          </button>
        ))}
      </div>
      {onUse && (
        <label className="mt-3 flex items-center gap-2 text-meta">
          <input type="checkbox" checked={useNew} disabled={busy} onChange={e => setUseNew(e.target.checked)} />
          {tr('accounts.useNew')}
        </label>
      )}
    </>
  )
  return (
    <ConfirmDialog
      title={
        <span className="flex items-center gap-2">
          <EngineIcon engine="codex" size={18} />
          {magpie
            ? tr('accounts.magpie')
            : exporting
              ? tr('accounts.export')
              : tr('accounts.pageTitle', { channel: 'ChatGPT' })}
        </span>
      }
      description={content}
      busy={busy}
      error={error}
      confirmLabel={tr('accounts.export')}
      cancelLabel={tr('accounts.cancel')}
      confirmDisabled={exporting && !selected.length}
      hideConfirm={!exporting}
      onConfirm={() => void transfer(exporting)}
      onCancel={() => {
        if (exporting || magpie) {
          setMagpie(null)
          setExporting(false)
          setError(null)
        } else closeAuthDialog()
      }}
    />
  )
}
