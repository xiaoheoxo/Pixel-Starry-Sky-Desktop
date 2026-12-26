import { useState } from 'react'
import { Bird, ChevronRight, CirclePlus, FileInput, FileOutput, MonitorSmartphone } from 'lucide-react'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { EngineIcon, useToast } from '@/ui'
import { tr, translateMessage } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { bridge } from '@/features/engine/store'
import type { MagpieAccount } from '../../../../shared/types/engine'
import { closeAuthDialog, openAuthDialog, type AuthDialogRequest } from './authDialogStore'
import { useAccounts, loadAccounts } from './accountsStore'
import { AccountAvatar, AccountIdentity, PlanTag } from './AccountsUI'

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
  const [magpie, setMagpie] = useState<MagpieAccount[] | null>(null)
  const [readingMagpie, setReadingMagpie] = useState(false)
  const [importingEmail, setImportingEmail] = useState<string | null>(null)
  const [selected, setSelected] = useState<string[]>(list?.current ? [list.current] : [])
  const [error, setError] = useState<string | null>(null)
  const [transferring, setTransferring] = useState(false)
  const busy = readingMagpie || transferring
  const accounts = list?.accounts ?? []
  const local = new Map(accounts.map(a => [a.email?.trim().toLowerCase(), a]))
  const magpieRows = magpie?.map(account => {
    const existing = local.get(account.email)
    const action = !existing ? 'import' : account.label && !existing.label ? 'rename' : 'added'
    return { account, action }
  })
  const pendingMagpie = magpieRows?.filter(row => row.action !== 'added') ?? []
  const namesOnly = pendingMagpie.every(row => row.action === 'rename')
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
      const rows = await bridge.magpieAccounts()
      if (rows) setMagpie(rows)
      else setError(tr('accounts.magpieError'))
    } catch {
      setError(tr('accounts.magpieError'))
    } finally {
      setReadingMagpie(false)
    }
  }
  const transfer = async (action: 'export' | 'import' | 'magpie', email?: string) => {
    if (!bridge || busy) return
    if (action === 'magpie' && (!list || !pendingMagpie.length)) return
    setTransferring(true)
    setImportingEmail(email ?? null)
    setError(null)
    try {
      if (action === 'export') {
        if (!(await bridge.exportCodexAccounts(selected))) return
        toast(tr('accounts.exported'))
      } else {
        const selectedRows = email ? pendingMagpie.filter(row => row.account.email === email) : pendingMagpie
        const result =
          action === 'magpie'
            ? await bridge.importMagpieAccounts(
                selectedRows.map(row => row.account.email),
                selectedRows.filter(row => row.action === 'rename').map(row => row.account.email),
              )
            : await bridge.importCodexAccounts()
        if (!result) return
        const renamed = 'renamed' in result ? Number(result.renamed) : 0
        const counts = tr('accounts.imported', {
          added: result.added.length,
          duplicate: result.duplicate,
          failed: result.failed,
        })
        const summary = renamed
          ? (result.added.length || result.failed || result.duplicate ? counts + ' ' : '') +
            tr('accounts.magpieRenamed', { n: renamed })
          : counts
        if (result.added.length || result.duplicate || renamed) await loadAccounts('codex')
        await selectFirst(result.added[0])
        if (result.failed || (!result.added.length && !renamed)) {
          const hint = action === 'magpie' ? 'accounts.magpieImportFailed' : 'accounts.importFailed'
          setError(result.failed ? summary + ' ' + tr(hint) : summary)
          return
        }
        toast(summary)
      }
      closeAuthDialog()
    } catch (err) {
      setError(translateMessage((err as Error).message))
    } finally {
      setTransferring(false)
      setImportingEmail(null)
    }
  }
  const magpieLabel =
    transferring && !importingEmail
      ? tr('accounts.magpieImporting')
      : list && !pendingMagpie.length
        ? tr('accounts.magpieAllAdded')
        : tr(namesOnly ? 'accounts.magpieRenameAll' : 'accounts.magpieImportAll', { n: pendingMagpie.length })
  const content = magpieRows ? (
    <>
      {namesOnly ? (
        !!pendingMagpie.length && <p className="mb-3 text-meta text-fg-muted">{tr('accounts.magpieRenameHint')}</p>
      ) : (
        <p className="mb-3 text-meta text-warn">{tr('accounts.magpieImportWarning')}</p>
      )}
      {!magpieRows.length && <p>{tr('accounts.magpieEmpty')}</p>}
      {magpieRows.map(({ account, action }) => {
        const { email } = account
        return (
          <button
            type="button"
            key={email}
            disabled={!list || action === 'added' || busy}
            className="flex w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-hover disabled:opacity-60"
            onClick={() => void transfer('magpie', email)}
          >
            <AccountIdentity account={account} />
            <span className="shrink-0 text-meta">
              {action === 'added'
                ? tr('accounts.added')
                : importingEmail === email
                  ? tr('accounts.magpieImporting')
                  : tr(action === 'rename' ? 'accounts.magpieRename' : 'accounts.magpieImport')}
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
          <AccountIdentity account={a} />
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
              } else if (action === 'import') void transfer(action)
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
      key={magpie ? 'magpie' : 'actions'}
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
      confirmLabel={magpie ? magpieLabel : tr('accounts.export')}
      cancelLabel={tr('accounts.cancel')}
      confirmDisabled={magpie ? !list || !pendingMagpie.length : !selected.length}
      hideConfirm={!exporting && !magpie?.length}
      onConfirm={() => void transfer(magpie ? 'magpie' : 'export')}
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
