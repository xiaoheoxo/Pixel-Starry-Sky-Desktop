import { useHidden } from '@/ui/privacy/store'
import { translateMessage } from '../../../i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
import { useEffect, useState } from 'react'
import { ExternalLink, LogOut, UserRound } from 'lucide-react'
import { useAccount } from '@/features/account'
import { LogoutConfirm } from '@/features/account/LogoutConfirm'
import { Avatar, Button, Segmented, Spinner, type SegmentedOption } from '@/ui'
import { SectionTitle, SettingGroup, SettingsSection } from '../../settings/SettingRow'
import { SyncSettings } from '../../settings/sync/SyncSettings'
import { AccountOverview } from './AccountOverview'
import { StorePages } from './StorePages'
import type { CloudRouteInfo } from '../../../../../shared/types/app-info'

export type AccountTab = 'overview' | 'plans' | 'topup'

const TABS: Array<SegmentedOption<AccountTab>> = [
  {
    value: 'overview',
    get label() {
      return tr('settings.account.AccountSection.overview')
    },
  },
  {
    value: 'plans',
    get label() {
      return tr('settings.account.AccountSection.subscriptionPlans')
    },
  },
  {
    value: 'topup',
    get label() {
      return tr('settings.account.AccountOverview.addCredits')
    },
  },
]

const ROUTE_MODES: Array<SegmentedOption<CloudRouteInfo['mode']>> = [
  {
    value: 'auto',
    get label() {
      return tr('settings.account.AccountSection.routeAuto')
    },
  },
  {
    value: 'cdn',
    get label() {
      return tr('settings.AboutSection.routeCdn')
    },
  },
  {
    value: 'direct',
    get label() {
      return tr('settings.AboutSection.routeDirect')
    },
  },
]

/** 设置 → 账号：资料、概览、订阅套餐、充值（docs/ui/settings.md §9）。
 *  按「节」排（docs/ui/settings-page-templates.md 模板二）：身份条在最上面，下面计费、同步、账号服务三节；
 *  概览 / 订阅套餐 / 充值的分段放在「计费」节标题右端，只切这一节 */
export function AccountSection() {
  useI18n()
  const acc = useAccount()
  const anonymous = useHidden('account')
  const [tab, setTab] = useState<AccountTab>('overview')
  const [confirmingLogout, setConfirmingLogout] = useState(false)

  if (acc.status === 'loading') {
    return (
      <section>
        <SectionTitle>{tr('settings.AboutSection.account')}</SectionTitle>
        <div className="flex items-center gap-2 text-ui text-fg-muted">
          <Spinner />
          {tr('account.AccountMenu.loadingAccount')}{' '}
        </div>
      </section>
    )
  }

  if (acc.status !== 'signed-in' || !acc.account || !acc.user) {
    return (
      <section>
        <SectionTitle>{tr('settings.AboutSection.account')}</SectionTitle>
        <div className="mb-8">
          <SignedOutCard />
        </div>
        <SettingsSection title={tr('settings.account.AccountSection.accountServices')}>
          <AccountService />
        </SettingsSection>
      </section>
    )
  }

  return (
    <section>
      <SectionTitle>{tr('settings.AboutSection.account')}</SectionTitle>

      {/* 身份条：不算一节；名字用 text-ui，不和吸顶页标题一样大 */}
      <div className="mb-8 rounded-xl bg-surface shadow-sm">
        <div className="flex items-center gap-3 px-5 py-3.5">
          {!anonymous && <Avatar name={acc.user.name} size={36} />}
          <div className="min-w-0 flex-1">
            <div className="truncate text-ui font-semibold text-fg">{acc.user.name}</div>
            <div className="selectable truncate text-meta text-fg-muted">{acc.user.email}</div>
          </div>
          {!confirmingLogout && (
            <Button
              variant="ghost"
              icon={LogOut}
              className="hover:text-danger"
              onClick={() => setConfirmingLogout(true)}
            >
              {tr('account.LogoutConfirm.signOut2')}{' '}
            </Button>
          )}
        </div>
        {confirmingLogout && (
          <LogoutConfirm
            className="border-t border-line-subtle px-5 py-4"
            onCancel={() => setConfirmingLogout(false)}
            onConfirm={() => void acc.logout()}
          />
        )}
      </div>

      <SettingsSection
        title={tr('settings.account.AccountSection.billing')}
        action={
          <Segmented
            size="sm"
            label={tr('settings.account.AccountSection.accountPage')}
            options={TABS}
            value={tab}
            onChange={setTab}
            className="max-w-full flex-wrap"
          />
        }
      >
        {tab === 'overview' ? (
          <AccountOverview
            account={acc.account}
            balanceText={acc.balanceText ?? '—'}
            error={translateMessage(acc.error)}
            refreshing={acc.refreshing}
            onRefresh={() => void acc.refresh()}
            onNavigate={setTab}
          />
        ) : (
          // key：换标签（或离开账号页）就重置，付款检测随之停止
          <StorePages key={tab} tab={tab} account={acc.account} onRefreshAccount={acc.refresh} />
        )}
      </SettingsSection>
      {/* 同步、账号服务是独立的节，不跟分段走 */}
      {window.pixelsky?.settingsSync && (
        <SettingsSection title={tr('settings.account.AccountSection.sync')}>
          <SyncSettings />
        </SettingsSection>
      )}
      <SettingsSection title={tr('settings.account.AccountSection.accountServices')}>
        <AccountService />
      </SettingsSection>
    </section>
  )
}

/** 未登录 / 登录中 */
function SignedOutCard() {
  useI18n()
  const acc = useAccount()
  const signingIn = acc.status === 'signing-in'
  return (
    <div className="flex flex-col gap-4 rounded-xl bg-surface p-5 shadow-sm">
      {acc.error && (
        <p role="alert" className="text-meta text-danger">
          {translateMessage(acc.error)}
        </p>
      )}
      <div className="flex items-center gap-3.5">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-subtle text-fg-muted">
          {signingIn ? <Spinner /> : <UserRound size={20} strokeWidth={1.5} />}
        </span>
        <div className="min-w-0">
          <div className="text-section font-semibold text-fg">
            {signingIn ? tr('account.AccountMenu.waitingForAuthorization') : tr('sidebar.SidebarFooter.notSignedIn')}
          </div>
          <p className="mt-0.5 text-meta text-fg-muted">
            {signingIn
              ? tr('account.AccountMenu.authorizationPageIsOpen')
              : tr('settings.account.AccountSection.signInToPixel')}
          </p>
        </div>
      </div>
      <div>
        {signingIn ? (
          <Button variant="outline" onClick={() => void acc.cancelLogin()}>
            {tr('account.AccountMenu.cancel')}{' '}
          </Button>
        ) : (
          <Button variant="primary" onClick={() => void acc.login()}>
            {tr('account.AccountMenu.signIn')}{' '}
          </Button>
        )}
      </div>
    </div>
  )
}

/** 认证服务地址 + 在浏览器中管理（复用「关于」页的固定链接 auth） */
function AccountService() {
  useI18n()
  const [authUrl, setAuthUrl] = useState<string | null>(null)
  const [route, setRoute] = useState<CloudRouteInfo | null>(null)
  const [switching, setSwitching] = useState(false)
  useEffect(() => {
    window.pixelsky?.app.getInfo().then(
      info => {
        setAuthUrl(info.authUrl)
        setRoute(info.cloudRoute)
      },
      () => setAuthUrl(null),
    )
  }, [])
  const pick = (mode: CloudRouteInfo['mode']): void => {
    if (!window.pixelsky || switching) return
    setSwitching(true)
    setRoute(r => r && { ...r, mode })
    void window.pixelsky.account
      .setCloudRoute(mode)
      .then(info => {
        setRoute(info)
        return window.pixelsky?.app.getInfo().then(i => setAuthUrl(i.authUrl))
      })
      .catch(() => undefined)
      .finally(() => setSwitching(false))
  }
  const routeName = (id: 'cdn' | 'direct'): string =>
    tr(id === 'cdn' ? 'settings.AboutSection.routeCdn' : 'settings.AboutSection.routeDirect')
  const pinnedDown = route && route.mode !== 'auto' && route.probe.find(p => p.id === route.mode)?.ms === null
  // 两行同一种写法（同 SettingRow）：标题、值在左（值用等宽小字），动作 / 选值控件在右，放不下时控件整块换行仍贴右
  return (
    <SettingGroup>
      <div className="relative px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="min-w-0 flex-[1_1_16em]">
            <div className="text-ui font-medium text-fg">{tr('settings.AboutSection.authenticationService')}</div>
            <div className="selectable mt-0.5 truncate font-mono text-meta text-fg-muted">
              {authUrl?.replace(/^https?:\/\//, '') ?? '—'}
            </div>
          </div>
          <Button
            variant="ghost"
            icon={ExternalLink}
            className="ml-auto h-7 px-2 text-meta"
            onClick={() => void window.pixelsky?.app.open('auth')}
          >
            {tr('settings.account.AccountSection.manageInBrowser')}{' '}
          </Button>
        </div>
      </div>
      {/* 有环境变量覆盖（测试站、本机）时 route 为 null，不显示（docs/network-direct.md §7） */}
      {route?.route && (
        <div className="relative px-5 py-3.5">
          <div aria-hidden className="pointer-events-none absolute top-0 right-5 left-5 h-px bg-line-subtle/55" />
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <div className="min-w-0 flex-[1_1_16em]">
              <div className="text-ui font-medium text-fg" title={tr('settings.account.AccountSection.routeHint')}>
                {tr('settings.AboutSection.cloudRoute')}
              </div>
              <div className="selectable mt-0.5 flex min-h-4 items-center gap-1.5 font-mono text-meta text-fg-muted">
                {switching ? <Spinner /> : <ProbeText probe={route.probe} name={routeName} />}
              </div>
            </div>
            <Segmented
              label={tr('settings.AboutSection.cloudRoute')}
              options={ROUTE_MODES}
              value={route.mode}
              onChange={pick}
              className="ml-auto"
            />
          </div>
          {pinnedDown && !switching && (
            <p className="mt-1.5 text-meta text-warning">{tr('settings.account.AccountSection.routePinnedDown')}</p>
          )}
        </div>
      )}
    </SettingGroup>
  )
}

/** 线路测速：1 秒以上写成秒，两条都通时给快的那条标「较快」（docs/ui/settings-page-templates.md §7 第 6 条） */
function ProbeText({ probe, name }: { probe: CloudRouteInfo['probe']; name: (id: 'cdn' | 'direct') => string }) {
  useI18n()
  const live = probe.filter((p): p is typeof p & { ms: number } => p.ms !== null)
  const fastest = live.length >= 2 ? live.reduce((a, b) => (b.ms < a.ms ? b : a)).id : null
  const time = (ms: number): string => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`)
  return (
    <span className="flex flex-wrap items-center gap-x-1.5">
      {probe.map((p, i) => (
        <span key={p.id} className="inline-flex items-center gap-1">
          {i > 0 && <span aria-hidden>·</span>}
          {name(p.id)} {p.ms === null ? tr('settings.AboutSection.routeDown') : time(p.ms)}
          {p.id === fastest && (
            <span className="rounded bg-accent-soft px-1 font-sans text-label text-accent-fg">
              {tr('settings.AboutSection.routeFaster')}
            </span>
          )}
        </span>
      ))}
    </span>
  )
}
