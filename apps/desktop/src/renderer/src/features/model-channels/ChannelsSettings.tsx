import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../i18n/core'
import { useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Columns2, LogIn, PanelTop } from 'lucide-react'
import { Logo, Button, EngineIcon, PlanBadge, Popover, Segmented, Select, Spinner, cn } from '@/ui'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { useAccount } from '@/features/account/useAccount'
import { usePlatformCatalog } from '@/features/account/platform'
import { useProviders } from '@/features/account/providers'
import { selfModelLabel, selfModelOptions } from '@/features/engine/labels'
import { useEngineCatalog } from '@/features/engine/catalog'
import { useEngineState } from '@/features/engine/store'
import { useMachines } from '@/features/machines/store'
import { useSettings } from '@/features/settings/SettingsProvider'
import { CustomApiSettings } from '@/features/settings/models/CustomApiSettings'
import {
  AUTH_ENGINE,
  buildChannelMenu,
  channelState,
  sameTarget,
  type AuthChannel,
  type ChannelChoice,
  type ChannelId,
} from './channelModel'
import {
  CHANNEL_NUMBER,
  accountText,
  channelFix,
  channelLabel,
  channelShort,
  channelStateText,
  executorName,
} from './channelLabels'
import { setGoogleNote, setMenuLayout, useChannelPrefs } from './channelPrefs'
import { planInfo } from './plans'
import { openAuthDialog } from './authDialogStore'
import { logoutEngine, useChannelEngines } from './loginStore'
import { currentNewTaskChoice, pinNewTask } from './newTaskDefault'
import { ACCOUNT_ENGINE, openAccountsPage, useAccounts } from './accountsStore'
import { AccountPickList } from './AccountsUI'
import { DotChannelSection } from '@/features/dot/DotChannelSection'
import { useDotMenuAvailable } from '@/features/dot/store'

export function ChannelsSettings() {
  useI18n()
  return (
    <div data-setting-title={tr('modelChannels.title')} className="flex flex-col gap-3">
      <PlatformCard />
      <h3 className="mt-2 flex items-center gap-3 text-ui font-semibold text-fg">
        {tr('channelSettings.subscriptions')}
        <span className="h-px flex-1 bg-line" />
      </h3>
      {/* 单列时共用操作栏宽度，避免账号下拉箭头把某一行的授权标记挤向左边。 */}
      <div className="grid grid-cols-1 gap-3 @min-[max(520px,36em)]:@max-[800px]:grid-cols-[minmax(0,1fr)_auto] @min-[800px]:grid-cols-3">
        <AuthCard channel="claude" />
        <AuthCard channel="chatgpt" />
        <AuthCard channel="google" />
      </div>
      <CustomApiSettings />
    </div>
  )
}

function Card({
  channel,
  status,
  sub,
  icon,
  primary,
  secondary,
  children,
  ready,
  balance,
}: {
  channel: ChannelId
  status: ReactNode
  sub?: ReactNode
  icon?: ReactNode
  primary?: ReactNode
  secondary?: ReactNode
  children?: ReactNode
  ready?: boolean
  balance?: string | null
}) {
  const platform = channel === 'platform'
  return (
    <div
      data-channel-card={channel}
      data-setting-title={channelLabel(channel)}
      className={cn(
        'min-w-0 rounded-xl bg-surface shadow-sm',
        !platform && '@max-[800px]:col-span-full @max-[800px]:grid @max-[800px]:grid-cols-subgrid [&>*]:col-span-full',
      )}
    >
      <div
        className={cn(
          'items-center gap-3 px-4 py-3',
          platform ? 'flex flex-wrap' : 'grid grid-cols-subgrid @min-[800px]:grid-cols-1 @min-[800px]:py-4',
        )}
      >
        {platform && <Logo size={36} />}
        <div
          className={cn(
            'min-w-0',
            platform && 'flex-1 basis-44 @min-[800px]:basis-auto',
            ready && 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2',
          )}
        >
          <div className="flex items-center gap-2 text-ui font-medium text-fg">
            {icon}
            <span className={ready ? 'truncate' : undefined}>
              {platform ? channelLabel(channel) : channelShort(channel)}
            </span>
          </div>
          {ready && (
            <span className="flex items-center gap-1.5 text-label whitespace-nowrap text-success @min-[max(520px,36em)]:@max-[800px]:row-span-2">
              <span className="size-1.5 rounded-full bg-current" />
              {tr('modelChannels.auth.done')}
            </span>
          )}
          <div
            className={cn(
              'mt-1 min-w-0 truncate text-meta text-fg-muted',
              ready && 'col-span-full leading-[max(18px,1.4em)] @min-[max(520px,36em)]:@max-[800px]:col-auto',
            )}
          >
            {status}
          </div>
          {sub && <div className="col-span-full mt-1 text-meta break-words text-fg-muted">{sub}</div>}
        </div>
        {balance && (
          <span className="text-ui font-semibold text-fg tabular-nums">
            <span className="mr-2 text-meta font-normal text-fg-muted">{tr('channelSettings.balance')}</span>
            {balance}
          </span>
        )}
        <div
          className={cn(
            'flex flex-wrap items-center justify-between gap-2 empty:hidden',
            !platform && '@min-[800px]:border-t @min-[800px]:border-line-subtle @min-[800px]:pt-3',
          )}
        >
          {primary}
          {secondary}
        </div>
      </div>
      {children}
    </div>
  )
}

function PlatformCard() {
  useI18n()
  const account = useAccount()
  const catalog = usePlatformCatalog()
  const settings = useSettings()
  const [signOut, setSignOut] = useState(false)
  if (!catalog.email)
    return (
      <Card
        channel="platform"
        status={tr('modelChannels.platform.desc')}
        primary={
          <Button variant="primary" icon={LogIn} onClick={() => void account.login()}>
            {tr('modelChannels.platform.signIn')}
          </Button>
        }
      />
    )
  return (
    <Card
      channel="platform"
      status={catalog.email}
      balance={account.balanceText}
      primary={
        <Button className="justify-center" onClick={() => settings.openSettings('account')}>
          {tr('modelChannels.platform.account')}
        </Button>
      }
      secondary={
        <>
          <Button variant="ghost" className="justify-center" onClick={() => setSignOut(true)}>
            {tr('modelChannels.platform.signOut')}
          </Button>
          {signOut && (
            <ConfirmDialog
              danger
              title={tr('channelSettings.signOut')}
              description={<span data-private="email">{catalog.email}</span>}
              confirmLabel={tr('modelChannels.platform.signOut')}
              cancelLabel={tr('customApi.cancel')}
              busy={false}
              onCancel={() => setSignOut(false)}
              onConfirm={() => {
                setSignOut(false)
                void account.logout()
              }}
            />
          )}
        </>
      }
    />
  )
}

function AuthCard({ channel }: { channel: AuthChannel }) {
  useI18n()
  const engine = AUTH_ENGINE[channel]
  const engines = useChannelEngines()
  const info = engines.find(e => e.id === engine)
  const machine = useMachines().currentId
  const settings = useSettings()
  const prefs = useChannelPrefs()
  const [confirm, setConfirm] = useState<'logout' | 'switch' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editingNote, setEditingNote] = useState(false)
  const [noteDraft, setNoteDraft] = useState('')
  const state = channelState(channel, {
    platform: { email: null, loaded: false, loading: false, groups: [] },
    engines,
    providers: [],
  })
  const fix = channelFix(state)
  const desc = tr(`modelChannels.${channel}.desc`)
  // 远程机器（SSH / WSL）上的引擎要在那台机器上登录（§6）
  const remote = machine !== 'local'
  // Codex 用 config.toml 里自己的接口（docs/ui/model-channels.md §3 第 6 条）
  const provider = state.kind === 'ready' && info?.auth?.kind === 'provider' ? (info.auth.provider ?? '') : null
  const localLogin = state.kind === 'ready' && !remote && provider === null && info?.auth?.kind !== 'apiKey'
  const canNote = channel === 'google' && localLogin
  // 订阅账号多开（docs/ui/engine-accounts.md）：本机、用订阅登录的才有账号下拉和「管理账号」
  const accountEngine = ACCOUNT_ENGINE[channel]
  const accounts = useAccounts(accountEngine)
  const multi = !!accountEngine && !!accounts && !remote && provider === null && info?.auth?.kind === 'login'
  const [picker, setPicker] = useState(false)
  const pickerAnchor = useRef<HTMLSpanElement>(null)

  const logout = (then?: () => void): void => {
    setBusy(true)
    setError(null)
    void logoutEngine(engine).then(err => {
      setBusy(false)
      setConfirm(null)
      if (err) setError(err)
      else then?.()
    })
  }

  let status: ReactNode = desc
  let primary: ReactNode = null
  let secondary: ReactNode = null
  if (state.kind === 'loading') status = <Spinner />
  else if (state.kind === 'ready') {
    if (channel === 'google' && provider === null && info?.auth?.kind !== 'apiKey') {
      const googlePlan = planInfo('google', info?.account?.plan)
      status = (
        <span className="inline-flex max-w-full items-center gap-1.5 align-bottom">
          <span className="truncate text-fg">{prefs.googleNote || 'Google'}</span>
          {googlePlan && <PlanBadge label={googlePlan.label} tone={googlePlan.tone} />}
          {canNote && !editingNote && (
            <button
              type="button"
              data-google-note-trigger
              onClick={() => {
                setNoteDraft(prefs.googleNote)
                setEditingNote(true)
              }}
              className="shrink-0 text-fg-muted underline hover:text-fg"
            >
              {tr(prefs.googleNote ? 'modelChannels.google.editNote' : 'modelChannels.google.note')}
            </button>
          )}
        </span>
      )
    } else {
      const fallback = localLogin
        ? executorName(engine)
        : tr(info?.auth?.kind === 'apiKey' ? 'modelChannels.authCard.apiKey' : 'modelChannels.auth.done')
      status = (
        <>
          <span className="text-fg">
            {provider !== null
              ? tr('modelChannels.authCard.provider', { p0: provider })
              : accountText(info?.account, channel) || fallback}
          </span>
          {multi && accounts.accounts.length > 1 && (
            <span> · {tr('accounts.count', { n: accounts.accounts.length })}</span>
          )}
        </>
      )
    }
    // 自己配置的接口不用授权、取消不掉：只在同时还登着账号时给「取消授权」
    if (multi) {
      primary = (
        <>
          <span ref={pickerAnchor} className="flex">
            <Button
              className="justify-center"
              aria-haspopup="menu"
              aria-expanded={picker}
              onClick={() => setPicker(v => !v)}
            >
              {tr('accounts.switch')}
              <ChevronDown size={13} strokeWidth={1.75} className="text-fg-muted" />
            </Button>
          </span>
          <Popover
            open={picker}
            onClose={() => setPicker(false)}
            anchor={pickerAnchor}
            side="bottom"
            align="end"
            className="max-h-[70vh] w-[360px] max-w-[90vw] overflow-y-auto"
            role="menu"
          >
            <AccountPickList
              engine={accountEngine}
              onDone={() => setPicker(false)}
              onManage={() => {
                setPicker(false)
                openAccountsPage(channel)
              }}
              footer={
                <>
                  <div role="separator" className="my-1 border-t border-line-subtle" />
                  <button
                    type="button"
                    data-menu-item
                    onClick={() => {
                      setPicker(false)
                      setConfirm('logout')
                    }}
                    className="flex h-8 w-full items-center rounded-md px-2 text-left text-ui text-danger hover:bg-hover"
                  >
                    {tr('accounts.logoutCurrent')}
                  </button>
                </>
              }
            />
          </Popover>
        </>
      )
      secondary = (
        <Button variant="ghost" className="justify-center" onClick={() => openAccountsPage(channel)}>
          {tr('accounts.manage')}
        </Button>
      )
    } else if (!remote && !(provider !== null && !info?.account)) {
      const logoutButton = (
        <Button variant="ghost" className="justify-center" onClick={() => setConfirm('logout')}>
          {tr('modelChannels.authCard.logout')}
        </Button>
      )
      if (provider === null) {
        primary = (
          <Button className="justify-center" onClick={() => setConfirm('switch')}>
            {tr('modelChannels.authCard.switch')}
          </Button>
        )
        secondary = logoutButton
      } else primary = logoutButton
    }
  } else if (state.kind === 'auth') {
    primary = remote ? null : (
      <Button variant="primary" onClick={() => openAuthDialog(channel)}>
        {tr(`modelChannels.${channel}.signIn`)}
      </Button>
    )
  } else {
    status = <span className="text-warn">{channelStateText(channel, state)}</span>
    primary = fix && (
      <Button onClick={() => settings.openSettings('engines')}>{tr(`modelChannels.action.${fixKey(fix)}`)}</Button>
    )
  }

  if (channel === 'chatgpt' && !remote && accounts && !multi && (state.kind === 'auth' || state.kind === 'ready')) {
    secondary = (
      <Button variant="ghost" onClick={() => openAccountsPage(channel)}>
        {tr('accounts.manage')}
      </Button>
    )
  }

  return (
    <>
      <Card
        channel={channel}
        status={status}
        sub={
          remote ? (
            tr('modelChannels.authCard.remote')
          ) : error ? (
            <span className="text-danger">{translateMessage(error)}</span>
          ) : provider !== null ? (
            tr('modelChannels.authCard.providerHint')
          ) : state.kind !== 'ready' && state.kind !== 'auth' ? (
            desc
          ) : null
        }
        ready={localLogin}
        icon={<EngineIcon engine={engine} size={21} />}
        primary={primary}
        secondary={secondary}
      >
        {/* ChatGPT Dot 复用本机保存的 ChatGPT 登录。 */}
        {channel === 'chatgpt' && !remote && <DotChannelSection />}
        {canNote && editingNote && (
          <form
            className="flex flex-col gap-1.5 border-t border-line-subtle px-4 py-2.5"
            onSubmit={e => {
              e.preventDefault()
              setGoogleNote(noteDraft)
              setEditingNote(false)
            }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                autoFocus
                data-google-note-input
                value={noteDraft}
                onChange={e => setNoteDraft(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setEditingNote(false)
                  }
                }}
                maxLength={120}
                spellCheck={false}
                placeholder={tr('modelChannels.google.notePlaceholder')}
                aria-label={tr('modelChannels.google.noteLabel')}
                className="h-8 min-w-24 flex-1 rounded-md border border-line bg-surface px-2.5 text-meta text-fg outline-none placeholder:text-fg-faint focus:border-line-strong"
              />
              <Button type="submit">{tr('modelChannels.google.noteSave')}</Button>
              {prefs.googleNote && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setGoogleNote('')
                    setEditingNote(false)
                  }}
                >
                  {tr('modelChannels.google.noteClear')}
                </Button>
              )}
              <Button type="button" variant="ghost" onClick={() => setEditingNote(false)}>
                {tr('modelChannels.auth.cancel')}
              </Button>
            </div>
            <p className="text-label text-fg-muted">{tr('modelChannels.google.noteHint')}</p>
          </form>
        )}
      </Card>
      {confirm && (
        <ConfirmDialog
          title={tr(
            confirm === 'switch' ? 'modelChannels.authCard.switchTitle' : 'modelChannels.authCard.logoutTitle',
            {
              p0: channelLabel(channel),
            },
          )}
          description={tr(
            confirm === 'switch' ? 'modelChannels.authCard.switchDesc' : 'modelChannels.authCard.logoutDesc',
            { p0: info?.name ?? engine },
          )}
          confirmLabel={tr(confirm === 'switch' ? 'modelChannels.authCard.switch' : 'modelChannels.authCard.logout')}
          cancelLabel={tr('modelChannels.auth.cancel')}
          danger={confirm === 'logout'}
          busy={busy}
          error={error}
          onCancel={() => setConfirm(null)}
          onConfirm={() => logout(confirm === 'switch' ? () => openAuthDialog(channel) : undefined)}
        />
      )}
    </>
  )
}

/** 按钮撑满它那一列、文字居中 */

const fixKey = (fix: NonNullable<ReturnType<typeof channelFix>>): 'install' | 'update' | 'view' =>
  fix === 'install' ? 'install' : fix === 'update' ? 'update' : 'view'

/** 输入框模型菜单的排法：标签页（默认）/ 两栏（§2.3） */
export function MenuLayoutRow() {
  useI18n()
  const prefs = useChannelPrefs()
  return (
    <div
      data-setting-title={tr('modelChannels.menu.layout')}
      className="flex items-center justify-between gap-4 rounded-xl bg-surface px-5 py-3.5 shadow-sm"
    >
      <div className="min-w-0">
        <div className="text-ui font-medium text-fg">{tr('modelChannels.menu.layout')}</div>
        <p className="mt-0.5 text-meta text-fg-muted">{tr('modelChannels.menu.layoutDesc')}</p>
      </div>
      <Segmented
        label={tr('modelChannels.menu.layout')}
        value={prefs.menuLayout}
        onChange={setMenuLayout}
        options={[
          { value: 'tabs', label: tr('modelChannels.menu.layoutTabs'), icon: PanelTop },
          { value: 'cols', label: tr('modelChannels.menu.layoutCols'), icon: Columns2 },
        ]}
      />
    </div>
  )
}

/** 「新对话用」：接着上次（默认）/ 固定为某个模型 */
export function NewTaskRow() {
  useI18n()
  const prefs = useChannelPrefs()
  const defaultEngine = useEngineState(s => s.defaults?.engine) ?? 'claude'
  const catalog = usePlatformCatalog()
  const providers = useProviders()
  const engines = useChannelEngines()
  const claudeCatalog = useEngineCatalog('claude')
  const codexCatalog = useEngineCatalog('codex')
  const agyCatalog = useEngineCatalog('antigravity')
  const codexAccounts = useAccounts('codex')
  const fixed = prefs.newTask.mode === 'fixed' ? prefs.newTask.choice : null
  const groups = buildChannelMenu({
    selection: fixed,
    dotAvailable: useDotMenuAvailable(codexAccounts?.current),
    current: null,
    platform: catalog,
    selfModels: {
      claude: selfModelOptions('claude', claudeCatalog?.models),
      chatgpt: selfModelOptions('codex', codexCatalog?.models),
      google: selfModelOptions('antigravity', agyCatalog?.models),
    },
    providers: providers.providers,
    engines,
    remembered: prefs.executors,
  })
  // 每个模型按它能跑的执行者各列一项（能换执行者的模型列两项）
  const options: Array<{ value: string; label: string; choice: ChannelChoice }> = []
  for (const g of groups)
    for (const row of g.rows)
      for (const engine of row.pick.options) {
        const choice: ChannelChoice = { ...row.target, engine }
        const provider = providers.providers.find(p => p.id === row.target.providerId)
        const model =
          g.channel === 'claude' || g.channel === 'chatgpt' || g.channel === 'google'
            ? selfModelLabel(engine, row.target.model, g.channel === 'google' ? agyCatalog?.models : undefined)
            : (row.target.model ?? '')
        const where = g.channel === 'custom' ? (provider?.name ?? channelShort('custom')) : channelShort(g.channel)
        options.push({
          value: `${row.key}|${engine}`,
          label: `${CHANNEL_NUMBER[g.channel]} ${where} · ${model} · ${executorName(engine)}`,
          choice,
        })
      }
  const value = fixed ? options.find(o => sameTarget(o.choice, fixed) && o.choice.engine === fixed.engine) : undefined
  const missing = !!fixed && !value

  return (
    <div
      data-setting-title={tr('modelChannels.newTask.title')}
      className="mt-2 rounded-xl bg-surface px-5 py-3.5 shadow-sm"
    >
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-ui font-medium text-fg">{tr('modelChannels.newTask.title')}</div>
          <p className="mt-0.5 text-meta text-fg-muted">{tr('modelChannels.newTask.desc')}</p>
        </div>
        <Segmented
          label={tr('modelChannels.newTask.title')}
          value={prefs.newTask.mode}
          onChange={mode => pinNewTask(mode === 'last' ? null : (value?.choice ?? currentNewTaskChoice(defaultEngine)))}
          options={[
            { value: 'last', label: tr('modelChannels.continueLast') },
            { value: 'fixed', label: tr('modelChannels.newTask.fixed') },
          ]}
        />
      </div>
      {fixed && (
        <div className={cn('mt-3 flex items-center gap-2')}>
          <Select
            label={tr('modelChannels.newTask.fixed')}
            value={value?.value ?? ''}
            placeholder={tr('modelChannels.newTask.pick')}
            options={options.map(o => ({ value: o.value, label: o.label }))}
            onChange={v => {
              const o = options.find(x => x.value === v)
              if (o) pinNewTask(o.choice)
            }}
            className="min-w-0 flex-1"
          />
        </div>
      )}
      {missing && <p className="mt-2 text-meta text-warn">{tr('modelChannels.newTask.missing')}</p>}
    </div>
  )
}
