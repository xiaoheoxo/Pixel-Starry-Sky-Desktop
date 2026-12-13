// 「提交到市场」三步对话框（docs/ui/feature-gaps-batch4.md §4，样稿 plugin-market-mockup.html）：
// 检查（本机路径、密钥、版本、来源）→ 说明（id、名字、要填的值）→ 提交（本机打包按商店规则检查，通过后走现有的上传）
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Check, X } from 'lucide-react'
import type { ExtensionEntry, ExtStorePickUploadResult } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { translateMessage } from '@/i18n/core'
import { isDemo } from '@/data/demo'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { Button, cn, Switch } from '@/ui'
import type { WorkspaceRef } from '../../../../../../shared/types/workspace'
import { extstoreBridge } from '@/features/extstore/bridge'
import { CheckReport } from '@/features/extstore/publish/CheckReport'
import { canSubmit } from '@/features/extstore/publish/publishModel'
import {
  argToInput,
  checkProblems,
  describeProblems,
  draftOf,
  isLocalPath,
  packFiles,
  removeArg,
  runsCommand,
  skillLocalPaths,
  type DraftProblem,
  type SubmitDraft,
} from './model'

const FIELD =
  'w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-list text-fg outline-none focus:border-accent-line'
const errorText = (e: unknown): string => translateMessage((e as Error)?.message ?? String(e))

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-meta text-fg-muted">{label}</span>
      {children}
    </label>
  )
}

function Problems({ list, ok }: { list: DraftProblem[]; ok: string }) {
  if (!list.length)
    return (
      <p className="flex items-center gap-1.5 text-ui text-fg-secondary">
        <Check size={14} className="text-accent" />
        {ok}
      </p>
    )
  return (
    <ul data-market-problems className="flex flex-col gap-1">
      {list.map((p, i) => (
        <li key={i} className="flex items-start gap-1.5 text-ui text-danger">
          <X size={14} className="mt-0.5 shrink-0" />
          <span className="break-words">{p.text}</span>
        </li>
      ))}
    </ul>
  )
}

type Phase = 'idle' | 'checking' | 'uploading' | 'done'

export function SubmitDialog({
  entry,
  workspace,
  onClose,
}: {
  entry: ExtensionEntry
  workspace: WorkspaceRef | null
  onClose: () => void
}) {
  const { t } = useI18n()
  const [draft, setDraft] = useState<SubmitDraft | null>(() => (entry.kind === 'skill' ? null : draftOf(entry)))
  const [step, setStep] = useState(0)
  const [publisher, setPublisher] = useState<string | null | undefined>(undefined)
  const [picked, setPicked] = useState<ExtStorePickUploadResult | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const bridge = extstoreBridge(),
      extensions = window.pixelsky?.extensions
    // 演示版：照样能看三步，只是不能读文件、不能提交
    if (isDemo || !bridge || !extensions) {
      setError(t('plugins.market.unsupported'))
      if (entry.kind === 'skill') setDraft(draftOf(entry))
      return
    }
    if (entry.kind === 'skill')
      extensions
        .skillFiles(entry.id, workspace)
        .then(files => alive && setDraft(draftOf(entry, files)))
        .catch(e => alive && setError(errorText(e)))
    bridge
      .publisher()
      .then(s => alive && setPublisher(s.publisher?.name ?? null))
      .catch(e => alive && setError(errorText(e)))
    return () => {
      alive = false
    }
  }, [])

  const problems = useMemo(() => {
    if (!draft) return []
    return step === 0 ? checkProblems(draft) : step === 1 ? describeProblems(draft, publisher ?? null) : []
  }, [draft, step, publisher])

  // 草稿一改，上次本机检查打的包就作废（不然会把改之前的内容提交上去）
  const edit = (fn: (d: SubmitDraft) => SubmitDraft): void => {
    setDraft(d => (d ? fn(d) : d))
    setPicked(null)
  }
  const patch = (next: Partial<SubmitDraft>): void => edit(d => ({ ...d, ...next }))
  const busy = phase === 'checking' || phase === 'uploading'

  const localCheck = async (): Promise<void> => {
    const bridge = extstoreBridge()
    if (!draft || !publisher || !bridge) return
    setPhase('checking')
    setError(null)
    try {
      const files = packFiles(draft, publisher, new Date().getFullYear())
      setPicked(await bridge.pickUpload({ files, name: `${publisher}.${draft.slug}` }))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setPhase('idle')
    }
  }
  const submit = async (): Promise<void> => {
    const bridge = extstoreBridge()
    if (!picked || !bridge) return
    setPhase('uploading')
    setError(null)
    try {
      await bridge.upload(picked.token)
      setPhase('done')
    } catch (e) {
      // token 用一次就失效：失败后要重新本机检查
      setPicked(null)
      setError(errorText(e))
      setPhase('idle')
    }
  }

  const submittable = !!picked && picked.token !== '' && canSubmit(picked.report, picked.checks)
  const confirm = ((): { label: string; disabled: boolean; run: () => void } => {
    if (phase === 'done') return { label: t('plugins.market.done'), disabled: false, run: onClose }
    if (step < 2)
      return {
        label: t('plugins.market.next'),
        disabled: !draft || problems.length > 0 || (step === 1 && !publisher),
        run: () => setStep(step + 1),
      }
    if (submittable) return { label: t('plugins.market.submit'), disabled: busy, run: () => void submit() }
    return { label: t('plugins.market.runCheck'), disabled: busy || !publisher, run: () => void localCheck() }
  })()

  const steps = [t('plugins.market.step.check'), t('plugins.market.step.describe'), t('plugins.market.step.submit')]
  const body = !draft ? (
    <p className="text-ui text-fg-muted">{t('plugins.market.loading')}</p>
  ) : (
    <div className="flex flex-col gap-3">
      <ol className="flex gap-2 text-meta" aria-label={t('plugins.market.open')}>
        {steps.map((label, i) => (
          <li
            key={label}
            aria-current={i === step ? 'step' : undefined}
            className={cn(
              'rounded-full border px-2.5 py-0.5',
              i === step ? 'border-accent-line bg-accent-soft text-fg' : 'border-line text-fg-muted',
            )}
          >
            {i + 1} · {label}
          </li>
        ))}
      </ol>
      {step === 0 && <CheckStep draft={draft} problems={problems} patch={patch} edit={edit} />}
      {step === 1 && <DescribeStep draft={draft} publisher={publisher} problems={problems} patch={patch} />}
      {step === 2 && (
        <div className="flex flex-col gap-2">
          <p className="text-ui text-warn">{t('plugins.market.ownWork')}</p>
          {runsCommand(draft) && (
            <div>
              <p className="text-meta text-fg-muted">{t('plugins.market.runs')}</p>
              <code className="mt-1 block break-all rounded-md bg-subtle px-2 py-1 text-meta">
                {runsCommand(draft)}
              </code>
            </div>
          )}
          <p className="text-meta text-fg-muted">{t('plugins.market.flow')}</p>
          {picked && phase !== 'done' && (
            <div data-market-report className="flex flex-col gap-1.5 rounded-md border border-line p-2.5">
              <p className="text-ui text-fg">
                {picked.id} {picked.version}
              </p>
              {!picked.checks.prefixOk && (
                <p className="text-ui text-danger">{t('plugins.market.prefixBad', { name: publisher ?? '' })}</p>
              )}
              {!picked.checks.versionNewer && (
                <p className="text-ui text-danger">{t('plugins.market.versionBad', { version: picked.version })}</p>
              )}
              <CheckReport report={picked.report} />
            </div>
          )}
          {phase === 'done' && picked && (
            <p role="status" className="text-ui text-fg">
              {t('plugins.market.submitted', { id: picked.id, version: picked.version })}
            </p>
          )}
        </div>
      )}
    </div>
  )

  return (
    <ConfirmDialog
      wide
      title={t('plugins.market.title', { name: entry.name })}
      description={body}
      confirmLabel={confirm.label}
      cancelLabel={t('plugins.market.cancel')}
      busy={busy}
      error={error}
      confirmDisabled={confirm.disabled}
      extra={
        step > 0 && phase !== 'done' ? { label: t('plugins.market.back'), onClick: () => setStep(step - 1) } : undefined
      }
      dirty={phase !== 'done'}
      onConfirm={confirm.run}
      onCancel={onClose}
    />
  )
}

function CheckStep({
  draft,
  problems,
  patch,
  edit,
}: {
  draft: SubmitDraft
  problems: DraftProblem[]
  patch: (next: Partial<SubmitDraft>) => void
  edit: (fn: (d: SubmitDraft) => SubmitDraft) => void
}) {
  const { t } = useI18n()
  if (draft.kind === 'skill') {
    const paths = skillLocalPaths(draft)
    return (
      <div className="flex flex-col gap-2">
        <p className="text-meta text-fg-muted">{t('plugins.market.files', { n: draft.files.length })}</p>
        <ul className="max-h-32 overflow-auto rounded-md bg-subtle px-2.5 py-1.5 text-meta">
          {draft.files.map(f => (
            <li key={f.path} className="break-all">
              {f.path}
            </li>
          ))}
        </ul>
        {draft.skipped.length > 0 && (
          <p className="break-words text-meta text-fg-muted">
            {t('plugins.market.skipped', { list: draft.skipped.slice(0, 8).join(t('plugins.hooks.separator')) })}
          </p>
        )}
        {paths.length > 0 && (
          <p className="break-words text-meta text-warn">
            {t('plugins.market.skillPaths', { list: paths.join(t('plugins.hooks.separator')) })}
          </p>
        )}
        <Field label={t('plugins.market.source')}>
          <input
            className={FIELD}
            value={draft.source}
            placeholder="https://github.com/…"
            onChange={e => patch({ source: e.target.value })}
          />
        </Field>
        <Problems list={problems} ok={t('plugins.market.checkOk')} />
      </div>
    )
  }
  const stripped = draft.inputs.map(x => x.name)
  return (
    <div className="flex flex-col gap-2">
      {draft.type === 'stdio' ? (
        <>
          <Field label={t('plugins.market.command')}>
            <input className={FIELD} value={draft.command} onChange={e => patch({ command: e.target.value })} />
          </Field>
          <div className="flex flex-col gap-1">
            <span className="text-meta text-fg-muted">{t('plugins.market.args')}</span>
            {draft.args.map((arg, i) => {
              const local = isLocalPath(arg)
              return (
                <div key={i} className="flex flex-wrap items-center gap-1.5" data-market-arg={i}>
                  <input
                    aria-label={`${t('plugins.market.args')} ${i + 1}`}
                    className={cn(FIELD, 'min-w-40 flex-1', local && 'border-danger')}
                    value={arg}
                    onChange={e => patch({ args: draft.args.map((a, k) => (k === i ? e.target.value : a)) })}
                  />
                  {local && (
                    <Button
                      onClick={() => {
                        edit(d => argToInput(d, i))
                      }}
                    >
                      {t('plugins.market.toInput')}
                    </Button>
                  )}
                  {local && (
                    <Button className="text-danger" onClick={() => edit(d => removeArg(d, i))}>
                      {t('plugins.market.removeArg')}
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        </>
      ) : (
        <Field label={t('plugins.market.url')}>
          <input className={FIELD} value={draft.url} onChange={e => patch({ url: e.target.value })} />
        </Field>
      )}
      {stripped.length > 0 && (
        <p className="break-words text-meta text-fg-muted">
          {t('plugins.market.stripped', { names: stripped.join(t('plugins.hooks.separator')) })}
        </p>
      )}
      <Field label={t('plugins.market.source')}>
        <input
          className={FIELD}
          value={draft.source}
          placeholder="https://github.com/…"
          onChange={e => patch({ source: e.target.value })}
        />
        <span className="text-meta text-fg-faint">{t('plugins.market.sourceHint')}</span>
      </Field>
      <Problems list={problems} ok={t('plugins.market.checkOk')} />
    </div>
  )
}

function DescribeStep({
  draft,
  publisher,
  problems,
  patch,
}: {
  draft: SubmitDraft
  publisher: string | null | undefined
  problems: DraftProblem[]
  patch: (next: Partial<SubmitDraft>) => void
}) {
  const { t } = useI18n()
  return (
    <div className="flex flex-col gap-2">
      {publisher === null && <p className="text-ui text-warn">{t('plugins.market.noPublisher')}</p>}
      <Field label={t('plugins.market.id')}>
        <div className="flex items-center gap-1">
          <span className="shrink-0 text-list text-fg-muted">{publisher ?? '…'}.</span>
          <input className={FIELD} value={draft.slug} onChange={e => patch({ slug: e.target.value.toLowerCase() })} />
        </div>
      </Field>
      <Field label={t('plugins.market.name')}>
        <input className={FIELD} value={draft.name} onChange={e => patch({ name: e.target.value })} />
      </Field>
      <Field label={t('plugins.market.description')}>
        <input className={FIELD} value={draft.description} onChange={e => patch({ description: e.target.value })} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label={t('plugins.market.version')}>
          <input className={FIELD} value={draft.version} onChange={e => patch({ version: e.target.value })} />
        </Field>
        <Field label={t('plugins.market.license')}>
          <input className={FIELD} value={draft.license} onChange={e => patch({ license: e.target.value })} />
        </Field>
      </div>
      {draft.license.trim() !== 'MIT' && (
        <Field label={t('plugins.market.licenseText')}>
          <textarea
            className={cn(FIELD, 'h-24 resize-y')}
            value={draft.licenseText}
            onChange={e => patch({ licenseText: e.target.value })}
          />
        </Field>
      )}
      {draft.inputs.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-meta text-fg-muted">{t('plugins.market.inputs')}</span>
          {draft.inputs.map((x, i) => {
            const set = (next: Partial<SubmitDraft['inputs'][number]>): void =>
              patch({ inputs: draft.inputs.map((y, k) => (k === i ? { ...y, ...next } : y)) })
            return (
              <div key={x.name} className="flex flex-wrap items-center gap-2" data-market-input={x.name}>
                <code className="w-36 shrink-0 break-all text-meta">{x.name}</code>
                <input
                  aria-label={`${x.name} · ${t('plugins.market.inputHint')}`}
                  className={cn(FIELD, 'min-w-40 flex-1')}
                  placeholder={t('plugins.market.inputHint')}
                  value={x.description}
                  onChange={e => set({ description: e.target.value })}
                />
                <span className="flex items-center gap-1 text-meta text-fg-muted">
                  <Switch
                    size="sm"
                    checked={x.required}
                    label={`${x.name} · ${t('plugins.market.required')}`}
                    onChange={required => set({ required })}
                  />
                  {t('plugins.market.required')}
                </span>
                <span className="flex items-center gap-1 text-meta text-fg-muted">
                  <Switch
                    size="sm"
                    checked={x.secret}
                    label={`${x.name} · ${t('plugins.market.secret')}`}
                    onChange={secret => set({ secret })}
                  />
                  {t('plugins.market.secret')}
                </span>
              </div>
            )
          })}
        </div>
      )}
      <Problems list={problems} ok={t('plugins.market.checkOk')} />
    </div>
  )
}
