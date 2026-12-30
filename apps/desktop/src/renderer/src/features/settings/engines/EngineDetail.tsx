import { translateMessage } from '../../../i18n/core'
import { useMachines } from '@/features/machines/store'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
// 设置 › 本机引擎 › 一个引擎的详情（docs/ui/engine-settings-redesign.md §3.2、§5，参考 Mirasim 设置 › 智能体 › Claude Code）：
// 头部（版本、路径、重新检测、检查更新、设为默认）→ 新会话默认值 → 对话 → 上下文 → 高级。
// 改了立刻保存。除「新会话默认值」外，对已开始的会话也生效：下一条消息开始前用新设置重启引擎进程并接上原对话。
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, CircleCheck, Download, LogIn, RefreshCw } from 'lucide-react'
import {
  EFFORT_PANEL_FACTORY,
  EFFORT_PANEL_KEYS,
  type Effort,
  type EngineCatalog,
  type EngineConfigPatch,
  type EngineLocalConfig,
  type InputPrediction,
  type BrowserToolsLevel,
  type PeekScope,
  type ResetCreditAuto,
  type PermissionMode,
} from '@pixelsky/protocol'
import { Button, CopyButton, EngineIcon, Select, Switch, cn } from '@/ui'
import { CodexSubagentCard } from '../CodexSubagentCard'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { useUnmountFlush } from '@/ui/useUnmountFlush'
import { platformModels, usePlatform } from '@/features/account/platform'
import { providersFor, useProviders } from '@/features/account/providers'
import { delays, limits, minimums, setPrediction, usePredictionSettings } from '../prediction'
import { platformModelsFor } from '@/features/channels/agentSource'
import { EFFORT_LABEL, PERMISSION_INFO, bridge, isLive, redetectEngines } from '@/features/engine'
import { envLines, parseEnvLines } from './envLines'
import { migrateEnv, providerEnvKeys } from './migrateEnv'
import { LaunchCard } from './LaunchCard'
import { AutoCompactControl } from './AutoCompactControl'
import { APPROVAL_RULE_ENGINES, ApprovalRulesGroup } from './ApprovalRulesGroup'
import { splitInstallCommand } from './installCommand'
import { AUTH_CHANNEL_OF, DefaultBadge, ENGINE_INTRO, ENGINE_STATUS, FIELD } from './parts'
import { openAuthDialog } from '@/features/model-channels/authDialogStore'
import {
  canInstall,
  canUpdate,
  hasNewer,
  installEngine,
  outcomeTitle,
  updateEngine,
  useEngineUpdate,
  type UpdateOutcome,
} from './engineUpdate'
import { JobProgress } from './JobProgress'
import { ContextWindowInput } from '../models/ContextWindowInput'
import { useEngineCatalog } from '@/features/engine/catalog'
import { demo, isDemo } from '@/data/demo'
import type { EngineLite } from '@/data/types'
import { GroupTitle } from '../SettingRow'

/** 「查看本机其他会话」的选项（docs/ui/import-collab.md 第 5 项③） */
const PEEK_OPTIONS = [
  { value: 'off', key: 'settings.engines.EngineDetail.peekOff' },
  { value: 'project', key: 'settings.engines.EngineDetail.peekProject' },
  { value: 'all', key: 'settings.engines.EngineDetail.peekAll' },
] as const

/** 「让 AI 使用内置浏览器」的选项（docs/ui/browser-mcp.md） */
const BROWSER_OPTIONS = [
  { value: 'off', key: 'settings.engines.EngineDetail.peekOff' },
  { value: 'read', key: 'settings.engines.EngineDetail.browserRead' },
  { value: 'act', key: 'settings.engines.EngineDetail.browserAct' },
] as const

function ClaudeGuardRow() {
  const local = useMachines().currentId === 'local'
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!local || !bridge) return
    let active = true
    bridge.systemProxy().then(
      s => {
        if (active) setEnabled(s.claudeGuard)
      },
      (e: Error) => {
        if (active) setError(e.message)
      },
    )
    return () => {
      active = false
    }
  }, [local])
  if (!local || !bridge) return null
  const title = tr('systemProxy.guardTitle')
  const onChange = async (next: boolean) => {
    if (!bridge || saving) return
    setSaving(true)
    setError('')
    try {
      const result = await bridge.setClaudeGuard(next)
      setEnabled(result.claudeGuard)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Row
      title={title}
      description={tr('systemProxy.guardDescription')}
      hint={error || undefined}
      control={
        <Switch label={title} checked={enabled ?? false} disabled={saving || enabled === null} onChange={onChange} />
      }
    />
  )
}

export function EngineDetail({
  engine: e,
  config,
  isDefault,
  onSave,
  onBack,
}: {
  engine: EngineLite
  config: EngineLocalConfig
  isDefault: boolean
  onSave: (patch: EngineConfigPatch) => Promise<void>
  onBack: () => void
}) {
  useI18n()
  const [error, setError] = useState<string | null>(null)
  const run = (patch: EngineConfigPatch): void => {
    setError(null)
    onSave(patch).catch((err: unknown) => setError((err as Error).message))
  }
  const d = config.defaults
  // 说明文字只提这个引擎有的开关：Claude Code 全有，Codex 没有 Ultracode，像素星空 / Antigravity 只有推理强度
  const tier = e.caps.ultracode ? '' : e.caps.thinkingSummaries ? 'NoUltracode' : 'Basic'
  // 新会话默认改成完全放行：影响以后所有新任务，先弹窗确认（docs/ui/full-access-confirm.md P4）
  const [confirmFull, setConfirmFull] = useState(false)
  // Codex 的并在「会话」组里，Claude Code 的在「多会话」组里
  const peekRow = (
    <>
      <Row
        title={tr('settings.engines.EngineDetail.peekSessions')}
        description={tr('settings.engines.EngineDetail.peekSessionsHint')}
        control={
          <Select
            label={tr('settings.engines.EngineDetail.peekSessions')}
            value={config.peekSessions}
            onChange={v => run({ peekSessions: v as PeekScope })}
            options={PEEK_OPTIONS.map(o => ({
              value: o.value,
              get label() {
                return tr(o.key)
              },
            }))}
          />
        }
      />
      {/* 派活（docs/ui/import-collab.md「第 5 项③ 加派活」）：范围跟查看一样，查看关着时不能开 */}
      <Row
        title={tr('settings.engines.EngineDetail.peerSend')}
        description={tr('settings.engines.EngineDetail.peerSendHint')}
        control={
          <Switch
            checked={config.peerSend}
            disabled={config.peekSessions === 'off'}
            label={tr('settings.engines.EngineDetail.peerSend')}
            onChange={on => run({ peerSend: on })}
          />
        }
      />
      <Row
        title={tr('settings.engines.EngineDetail.browserTools')}
        description={tr('settings.engines.EngineDetail.browserToolsHint')}
        control={
          <Select
            label={tr('settings.engines.EngineDetail.browserTools')}
            value={config.browserTools}
            onChange={v => run({ browserTools: v as BrowserToolsLevel })}
            options={BROWSER_OPTIONS.map(o => ({
              value: o.value,
              get label() {
                return tr(o.key)
              },
            }))}
          />
        }
      />
    </>
  )

  return (
    <section>
      {confirmFull && (
        <ConfirmDialog
          title={tr('fullAccess.default.title')}
          description={
            <>
              <p>{tr('fullAccess.default.body', { p0: e.name })}</p>
              <p className="mt-1.5 text-fg-muted">{tr('fullAccess.default.note')}</p>
            </>
          }
          confirmLabel={tr('fullAccess.default.ok')}
          cancelLabel={tr('fullAccess.confirm.cancel')}
          warn
          busy={false}
          onCancel={() => setConfirmFull(false)}
          onConfirm={() => {
            setConfirmFull(false)
            run({ defaults: { permissionMode: 'full' } })
          }}
        />
      )}
      <button
        type="button"
        onClick={onBack}
        className="-ml-1 mb-4 inline-flex items-center gap-0.5 rounded-md px-1 py-0.5 text-meta text-fg-muted hover:text-fg"
      >
        <ChevronLeft size={14} />
        {tr('settings.engines.EngineDetail.allEngines')}{' '}
      </button>

      <Header engine={e} isDefault={isDefault} />
      {e.id === 'codex' && <p className="mt-3 text-meta text-fg-muted">{tr('codex.nativeSettings')}</p>}
      <p className="mt-4 mb-2 rounded-lg bg-subtle px-3 py-2 text-meta text-fg-muted">
        {tr('settings.engines.EngineDetail.changesTakeEffectImmediately', { p0: e.name })}
      </p>

      {error && (
        <p role="alert" className="mt-3 text-meta text-danger">
          {translateMessage(error)}
        </p>
      )}

      {/* 引擎运行时报的配置类警告（docs/ui/ai-commit-codex-warnings-history.md §3）：不进对话，放在这里 */}
      {e.configWarnings?.length ? (
        <Group title={tr('engineConfigWarnings.title')} note={tr('engineConfigWarnings.note', { p0: e.name })}>
          {e.configWarnings.map(text => (
            <p
              key={text}
              className="-mx-2 border-t border-line-subtle px-2 py-3 text-meta whitespace-pre-wrap break-words text-fg-secondary first:border-t-0"
            >
              {/* 像素星空的 Git Bash 提示是中文，按词典翻译；Codex 的原文不认识时原样显示 */}
              {translateMessage(text)}
            </p>
          ))}
        </Group>
      ) : null}

      <Group
        title={tr('settings.engines.EngineDetail.newConversationDefaults')}
        note={tr(config.rememberChoices ? 'engineDefaults.noteRemember' : `engineDefaults.note${tier}`)}
      >
        <Row
          title={tr('session.Composer.reasoningEffort')}
          description={tr('settings.engines.EngineDetail.higherEffortSpendsMore')}
          control={
            <Select
              label={tr('settings.engines.EngineDetail.defaultReasoningEffort')}
              value={d.effort ?? ''}
              onChange={v => run({ defaults: { effort: (v || null) as Effort | null } })}
              options={[
                { value: '', label: tr('settings.engines.EngineDetail.default', { p0: e.name }) },
                ...e.caps.efforts.map(x => ({ value: x, label: EFFORT_LABEL[x] })),
              ]}
            />
          }
        />
        <Row
          title={tr('settings.engines.EngineDetail.permissions')}
          description={PERMISSION_INFO[d.permissionMode].hint}
          control={
            <Select
              label={tr('settings.engines.EngineDetail.defaultPermissions')}
              value={d.permissionMode}
              onChange={v =>
                v === 'full' && d.permissionMode !== 'full'
                  ? setConfirmFull(true)
                  : run({ defaults: { permissionMode: v as PermissionMode } })
              }
              options={e.caps.permissionModes.map(m => ({ value: m, label: PERMISSION_INFO[m].label }))}
            />
          }
        />
        {e.caps.fast && (
          <Row
            title={tr('session.ComposerMenus.fastMode')}
            description={tr('settings.engines.EngineDetail.fasterRepliesWithHigher')}
            control={
              <Switch
                checked={d.fast}
                label={tr('settings.engines.EngineDetail.enableFastModeBy')}
                onChange={on => run({ defaults: { fast: on } })}
              />
            }
          />
        )}
        {e.caps.ultracode && (
          <Row
            title="Ultracode"
            description={tr('settings.engines.EngineDetail.orchestrateMultipleSubagentsFor')}
            control={
              <Switch
                checked={d.ultracode}
                tone="ultracode"
                label={tr('settings.engines.EngineDetail.enableUltracodeByDefault')}
                onChange={on => run({ defaults: { ultracode: on } })}
              />
            }
          />
        )}
        {e.caps.thinkingSummaries && (
          <Row
            title={tr('settings.engines.EngineDetail.showThinking')}
            description={tr('settings.engines.EngineDetail.onRequestAndShow')}
            control={
              <Switch
                checked={d.thinkingSummaries}
                label={tr('settings.engines.EngineDetail.showThinkingByDefault')}
                onChange={on => run({ defaults: { thinkingSummaries: on } })}
              />
            }
          />
        )}
        <Row
          title={tr('engineDefaults.remember')}
          description={tr(`engineDefaults.rememberDesc${tier}`)}
          control={
            <Switch
              checked={config.rememberChoices}
              label={tr('engineDefaults.remember')}
              onChange={on => run({ rememberChoices: on })}
            />
          }
        />
        {e.id === 'claude' && <ClaudeGuardRow />}
        <Row
          title={tr('engineDefaults.factory')}
          description={tr(
            tier === ''
              ? 'engineDefaults.factoryHint'
              : tier === 'NoUltracode'
                ? 'settingsEngines.factoryNoUltracode'
                : 'settingsEngines.factoryBasic',
          )}
          control={
            <Button
              variant="outline"
              className="h-7 px-2.5 text-meta"
              disabled={EFFORT_PANEL_KEYS.every(k => d[k] === EFFORT_PANEL_FACTORY[k])}
              onClick={() => run({ defaults: { ...EFFORT_PANEL_FACTORY } })}
            >
              {tr('engineDefaults.factory')}
            </Button>
          }
        />
      </Group>

      {/* Codex 没有 launchSettings，但输入预测在这一组：只按 launchSettings 判断会让它整组不显示 */}
      {(e.caps.launchSettings || e.id === 'codex' || e.id === 'antigravity') && (
        <Group
          title={tr(e.id === 'codex' ? 'settingsEngines.codexSession' : 'settings.engines.EngineDetail.conversation')}
        >
          {e.caps.launchSettings && (
            <OutputStyleRow engine={e} value={config.outputStyle} onChange={outputStyle => run({ outputStyle })} />
          )}
          {/* Antigravity 的提问、自动列任务靠追加系统提示（docs/antigravity-engine.md §12） */}
          {/* Codex 引擎一直读这个开关（request_user_input、异步提问），以前设置里没露出来 */}
          {(e.caps.launchSettings || e.id === 'antigravity' || e.id === 'codex') && (
            <>
              <Row
                title={tr('settings.engines.EngineDetail.allowQuestionsDuringTasks')}
                description={tr(
                  e.id === 'antigravity'
                    ? 'settings.engines.EngineDetail.onPauseToAskAgy'
                    : 'settings.engines.EngineDetail.onPauseToAsk',
                )}
                control={
                  <Switch
                    checked={config.askQuestions}
                    label={tr('settings.engines.EngineDetail.allowQuestionsDuringTasks')}
                    onChange={on => run({ askQuestions: on })}
                  />
                }
              />
            </>
          )}
          {/* 输入预测（docs/ui/codex-input-prediction.md）：实验，默认关 */}
          {e.id === 'codex' && (
            <Row
              title={tr('settings.engines.EngineDetail.inputPrediction')}
              description={tr('settings.engines.EngineDetail.inputPredictionHint')}
              control={
                <Switch
                  checked={config.inputPrediction !== 'off'}
                  label={tr('settings.engines.EngineDetail.inputPrediction')}
                  onChange={on => run({ inputPrediction: on ? 'cheap' : 'off' })}
                />
              }
            >
              {config.inputPrediction !== 'off' && (
                <Select<Exclude<InputPrediction, 'off'>>
                  label={tr('settings.engines.EngineDetail.inputPredictionModel')}
                  value={config.inputPrediction}
                  onChange={v => run({ inputPrediction: v })}
                  options={[
                    { value: 'cheap', label: tr('settings.engines.EngineDetail.inputPredictionCheap') },
                    { value: 'same', label: tr('settings.engines.EngineDetail.inputPredictionSame') },
                  ]}
                />
              )}
            </Row>
          )}
          {e.id === 'codex' && <PredictionRows />}
          {(e.id === 'claude' || e.id === 'antigravity') && (
            <Row
              title={tr('settings.engines.EngineDetail.autoPlan')}
              description={tr(
                e.id === 'antigravity'
                  ? 'settings.engines.EngineDetail.autoPlanHintAgy'
                  : 'settings.engines.EngineDetail.autoPlanHint',
              )}
              control={
                <Switch
                  checked={config.autoPlan}
                  label={tr('settings.engines.EngineDetail.autoPlan')}
                  onChange={on => run({ autoPlan: on })}
                />
              }
            />
          )}
          {/* 重置卡（docs/ui/codex-reset-card.md §3）：默认关，打开时 95% / 1 天 / 1 张 */}
          {e.id === 'codex' && (
            <Row
              title={tr('resetCard.settings.auto')}
              description={tr('resetCard.settings.autoHint')}
              control={
                <Switch
                  checked={!!config.resetCreditAuto}
                  label={tr('resetCard.settings.auto')}
                  onChange={on => run({ resetCreditAuto: on ? { threshold: 95, minLeftHours: 24, perWeek: 1 } : null })}
                />
              }
            >
              {config.resetCreditAuto && (
                <ResetAutoFields value={config.resetCreditAuto} onChange={v => run({ resetCreditAuto: v })} />
              )}
            </Row>
          )}
          {e.id === 'codex' && peekRow}
        </Group>
      )}
      {/* Codex 派出的子智能体用哪个模型（原来在设置 › 子智能体，docs/ui/settings-reorg.md §4） */}
      {e.id === 'codex' && (
        <div className="mt-7">
          <CodexSubagentCard onError={setError} />
        </div>
      )}
      {/* 多会话（docs/ui/import-collab.md 第 5 项③④）：只读查看本机其他会话；Claude Code 自带的跨会话收件 */}
      {(e.id === 'claude' || e.id === 'antigravity' || e.id === 'omp') && (
        <Group title={tr('settings.engines.EngineDetail.multiSession')}>
          {peekRow}
          {e.caps.launchSettings && (
            <Row
              title={tr('settings.engines.EngineDetail.peerMessages')}
              description={tr('settings.engines.EngineDetail.peerMessagesHint')}
              control={
                <Switch
                  checked={config.peerMessages}
                  label={tr('settings.engines.EngineDetail.peerMessages')}
                  onChange={on => run({ peerMessages: on })}
                />
              }
            />
          )}
        </Group>
      )}
      {/* 上下文（GitHub #20）：Codex 也有自动压缩和模型窗口；压缩用的模型只有 Claude Code 能换。
          像素星空只有阈值（Pi 补丁按比例判断，docs/own-cli.md §15）；本机模型的窗口 Pi 自己知道，不显示 */}
      {/* Antigravity 只有阈值：到了由我们在下一条消息前发 /compact；窗口 agy 自己报、不能改（docs/antigravity-engine.md §12） */}
      {/* oh-my-pi 只有阈值：启动时叠加的设置里写 compaction.thresholdPercent / thresholdTokens（docs/ui/compact-threshold-custom.md §3）；
          窗口、压缩用的模型照它自己的设置（~/.omp） */}
      <Group title={tr('session.ContextWindowButton.context2')}>
        <Row
          title={tr('settings.engines.EngineDetail.autocompactThreshold')}
          description={tr('settings.engines.EngineDetail.automaticallyCompactAtThis')}
          hint={
            e.id === 'codex'
              ? tr('contextWindow.codexCompactHint')
              : e.id === 'pixel'
                ? tr('contextWindow.pixelCompactHint')
                : e.id === 'antigravity'
                  ? tr('contextWindow.agyCompactHint')
                  : e.id === 'omp'
                    ? tr('contextWindow.ompCompactHint')
                    : undefined
          }
          control={
            <AutoCompactControl
              engine={e.id}
              label={tr('settings.engines.EngineDetail.autocompactThreshold')}
              pct={config.autoCompactPct}
              tokens={config.autoCompactTokens}
              onChange={run}
            />
          }
        />
        {e.caps.launchSettings && e.id !== 'omp' && (
          <CompactModelRow engine={e} value={config.compactModel} onChange={compactModel => run({ compactModel })} />
        )}
        {e.id === 'codex' && (
          <AutoReviewModelRow value={config.autoReviewModel} onChange={autoReviewModel => run({ autoReviewModel })} />
        )}
        {e.id !== 'pixel' && e.id !== 'antigravity' && e.id !== 'omp' && (
          <ModelWindowsRow
            engine={e}
            windows={config.contextWindows.self}
            onChange={(model, value) => run({ contextWindows: { self: { [model]: value } } })}
          />
        )}
      </Group>

      {APPROVAL_RULE_ENGINES.includes(e.id) && <ApprovalRulesGroup engine={e.id} onError={setError} />}

      <Group title={tr('settings.engines.EngineDetail.advanced')}>
        <Row
          title={tr('settings.engines.EngineDetail.showInEngineMenu')}
          description={tr('settings.engines.EngineDetail.hideThisEngineFrom')}
          hint={isDefault ? tr('settings.engines.EngineDetail.defaultEngineCannotBe') : undefined}
          control={
            <Switch
              checked={!config.hidden}
              disabled={isDefault}
              label={tr('settings.engines.EngineDetail.showInEngineMenu')}
              onChange={on => run({ hidden: !on })}
            />
          }
        />
        <LaunchRows engine={e} config={config} onSave={onSave} />
      </Group>
    </section>
  )
}

/** 头部：图标、名字、默认角标、版本 · 路径、介绍；右侧重新检测、检查更新 */
function Header({ engine: e, isDefault }: { engine: EngineLite; isDefault: boolean }) {
  useI18n()
  // 和列表那一行共用（engineUpdate.ts）：在列表点了「更新」，进详情也看得到进度和结果
  const { updating, action, job, result } = useEngineUpdate(e.id)
  const [redetecting, setRedetecting] = useState(false)
  const newer = hasNewer(e)
  const installable = canInstall(e)
  const redetect = async (): Promise<void> => {
    if (!isLive) return
    setRedetecting(true)
    try {
      await redetectEngines()
    } finally {
      setRedetecting(false)
    }
  }

  const ready = e.status === 'ready'
  return (
    <div>
      <div data-setting-title={e.name} className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-line bg-subtle">
          <EngineIcon engine={e.id} size={22} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-section font-semibold text-fg">{e.name}</h3>
            {isDefault && <DefaultBadge />}
            {ready ? (
              <span className="inline-flex items-center gap-1 text-meta text-success">
                <CircleCheck size={12} />
                {tr('settings.editor.EditorSection.available')}{' '}
              </span>
            ) : (
              <span className="text-meta text-warn">{ENGINE_STATUS[e.status] ?? e.status}</span>
            )}
          </div>
          <div className="selectable mt-0.5 truncate font-mono text-meta text-fg-muted" title={e.path ?? undefined}>
            {[e.version ? `v${e.version}` : null, e.path].filter(Boolean).join(' · ') ||
              tr('settings.engines.EngineDetail.executableNotDetected')}
          </div>
          <p className="mt-1 text-meta text-fg-secondary">{ENGINE_INTRO[e.id]}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button
            variant="outline"
            icon={RefreshCw}
            className="h-8 px-3 text-meta"
            disabled={redetecting || !isLive}
            onClick={() => void redetect()}
          >
            {redetecting ? tr('settings.engines.EngineDetail.detecting') : tr('session.SourceHintBar.detectAgain')}
          </Button>
          {e.status === 'unauthenticated' && e.id in AUTH_CHANNEL_OF && (
            <Button
              variant="primary"
              icon={LogIn}
              className="h-8 px-3 text-meta"
              onClick={() => openAuthDialog(AUTH_CHANNEL_OF[e.id as keyof typeof AUTH_CHANNEL_OF])}
            >
              {tr('modelChannels.action.auth')}
            </Button>
          )}
          {(installable || (updating && action === 'install')) && (
            <Button
              variant="primary"
              icon={Download}
              className="h-8 px-3 text-meta"
              disabled={updating}
              title={tr('engineJob.installTitle', { p0: e.name })}
              onClick={() => void installEngine(e)}
            >
              {updating ? tr('engineJob.installing') : tr('engineJob.install')}
            </Button>
          )}
          {canUpdate(e) && (
            <span data-setting-title="检查更新" className="rounded-md">
              <Button
                variant={newer ? 'primary' : 'outline'}
                icon={Download}
                className="h-8 px-3 text-meta"
                disabled={updating}
                onClick={() => void updateEngine(e)}
              >
                {updating
                  ? newer
                    ? tr('settings.engines.engineUpdate.updatingShort')
                    : tr('settings.engines.EngineDetail.checkingForUpdates')
                  : newer
                    ? tr('settings.engines.engineUpdate.updateTo', { p0: e.latestVersion })
                    : tr('settings.AboutSection.checkForUpdates')}
              </Button>
            </span>
          )}
        </div>
      </div>
      {!ready && e.message && !(updating && action === 'install') && (
        <div className="selectable mt-3 rounded-lg border border-line px-3 py-2 text-meta">
          <InstallMessage message={translateMessage(e.message)} />
          {installable && (
            <p className="mt-1 text-fg-secondary">
              {tr(
                e.id === 'claude'
                  ? 'engineJob.installHintClaude'
                  : e.id === 'codex'
                    ? 'engineJob.installHintCodex'
                    : 'engineJob.installHint',
              )}
            </p>
          )}
        </div>
      )}
      {newer && !updating && !result && (
        <p className="mt-3 text-meta text-fg-secondary">
          {tr('settings.engines.engineUpdate.newVersionAvailable', { p0: e.latestVersion, p1: e.version })}
        </p>
      )}
      {updating && job && <JobProgress job={job} />}
      {updating && action === 'update' && (
        <p className="mt-2 text-meta text-fg-muted">
          {e.id === 'codex'
            ? tr('settings.engines.engineUpdate.runningNpmUpdate')
            : tr('settings.engines.EngineDetail.runningClaudeUpdateThis')}
        </p>
      )}
      {result && <UpdateResult result={result} />}
    </div>
  )
}

function UpdateResult({ result }: { result: UpdateOutcome }) {
  useI18n()
  if ('error' in result) {
    return (
      <p role="alert" className="mt-3 rounded-lg border border-line px-3 py-2 text-meta text-danger">
        {translateMessage(result.error)}
      </p>
    )
  }
  const changed = result.version && result.before && result.version !== result.before
  const title = outcomeTitle(result)
  return (
    <div role="status" className="mt-3 rounded-lg border border-line px-3 py-2">
      <p className={cn('text-meta', result.ok ? 'text-fg' : 'text-danger')}>{title}</p>
      {result.output && (
        <pre className="selectable mt-1.5 overflow-x-auto font-mono text-label whitespace-pre-wrap text-fg-muted">
          {result.output}
        </pre>
      )}
      {result.ok && changed && (
        <p className="mt-1.5 text-label text-fg-faint">
          {tr('settings.engines.EngineDetail.newConversationsUseUpdated')}
        </p>
      )}
    </div>
  )
}

/** 输出风格：列表从引擎的初始化握手里读（不发消息），读不到时只显示「跟随」和已经选的那个 */
function OutputStyleRow({
  engine: e,
  value,
  onChange,
}: {
  engine: EngineLite
  value: string | null
  onChange: (v: string | null) => void
}) {
  useI18n()
  const [catalog, setCatalog] = useState<EngineCatalog | null>(isDemo ? demo().engines.catalog : null)
  const [loading, setLoading] = useState(isLive)
  useEffect(() => {
    if (!bridge) return
    let alive = true
    void bridge
      .catalog(e.id)
      .then(c => alive && setCatalog(c))
      .catch(() => alive && setCatalog({ outputStyles: [], currentOutputStyle: null }))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [e.id])

  const styles = catalog?.outputStyles ?? []
  const follow = catalog?.currentOutputStyle
    ? tr('settings.engines.EngineDetail.useEngineSettings', { p0: catalog.currentOutputStyle })
    : tr('settings.engines.EngineDetail.useEngineSettings2')
  return (
    <Row
      title={tr('settings.engines.EngineDetail.outputStyle')}
      description={tr('settings.engines.EngineDetail.changesWritingStyleNot', { p0: e.name })}
      hint={
        !loading && styles.length === 0 ? tr('settings.engines.EngineDetail.couldNotLoadS', { p0: e.name }) : undefined
      }
      control={
        <Select
          label={tr('settings.engines.EngineDetail.outputStyle')}
          disabled={loading}
          value={value ?? ''}
          onChange={v => onChange(v || null)}
          options={[
            { value: '', label: loading ? tr('settings.engines.EngineDetail.loading') : follow },
            ...(value && !styles.includes(value)
              ? [{ value, label: tr('settings.engines.EngineDetail.notFound', { p0: value }) }]
              : []),
            ...styles.map(x => ({ value: x, label: x })),
          ]}
        />
      }
    />
  )
}

/**
 * 用自己账号时每个模型的上下文窗口（GitHub #20，docs/ui/context-settings-branch-switch.md §2.2）：
 * 列出引擎自己报的模型，再加上填过、但现在列表里没有的（好清掉）
 */
function ModelWindowsRow({
  engine: e,
  windows,
  onChange,
}: {
  engine: EngineLite
  windows: Record<string, number>
  onChange: (model: string, value: number | null) => void
}) {
  useI18n()
  const live = useEngineCatalog(e.id)
  const catalog = isLive ? live : isDemo && e.id === 'claude' ? demo().engines.catalog : null
  const listed = (catalog?.models ?? []).map(m => ({ id: m.id, label: m.label }))
  const extra = Object.keys(windows)
    .filter(id => !listed.some(m => m.id === id))
    .map(id => ({ id, label: id }))
  const models = [...listed, ...extra]
  return (
    <Row title={tr('contextWindow.engineTitle')} description={tr('contextWindow.engineHint', { engine: e.name })}>
      {models.length === 0 ? (
        <p className="text-meta text-fg-faint">{tr('contextWindow.noModels', { engine: e.name })}</p>
      ) : (
        <div data-model-windows className="overflow-hidden rounded-lg border border-line-subtle">
          {models.map(m => (
            <div
              key={m.id}
              className="flex items-center gap-3 border-t border-line-subtle px-3 py-1.5 first:border-t-0"
            >
              <span className="min-w-0 flex-1 truncate text-meta text-fg">
                {m.label}
                {m.label !== m.id && <span className="ml-2 font-mono text-fg-faint">{m.id}</span>}
              </span>
              <ContextWindowInput
                value={windows[m.id] ?? null}
                label={tr('contextWindow.of', { model: m.id })}
                commit="blur"
                onChange={value => onChange(m.id, value)}
              />
            </div>
          ))}
        </div>
      )}
    </Row>
  )
}

/** 压缩上下文用的模型（plan-search-panes-compact.md §3）：只对平台会话生效 */
function CompactModelRow({
  engine: e,
  value,
  onChange,
}: {
  engine: EngineLite
  value: string | null
  onChange: (v: string | null) => void
}) {
  useI18n()
  const platform = usePlatform()
  const models = platformModels(platform.groups)
  return (
    <Row
      title={tr('settings.engines.EngineDetail.contextCompactionModel')}
      description={tr('settings.engines.EngineDetail.platformConversationsOnlyUse', { p0: e.name })}
      control={
        <Select
          label={tr('settings.engines.EngineDetail.contextCompactionModel2', { p0: e.name })}
          mono
          value={value ?? ''}
          onChange={v => onChange(v || null)}
          options={[
            {
              value: '',
              get label() {
                return tr('settings.engines.EngineDetail.useConversationModel')
              },
            },
            ...(value && !models.includes(value) ? [{ value, label: value }] : []),
            ...models.map(m => ({ value: m, label: m })),
          ]}
        />
      }
    />
  )
}

/** Codex 自动审核用的模型（docs/ui/codex-auto-review-model.md）：只管平台和自定义接口的对话，不选就跟随对话模型 */
function AutoReviewModelRow({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  useI18n()
  const platform = usePlatform()
  const models = platformModelsFor('codex', platform.groups)
  return (
    <Row
      title={tr('settings.engines.EngineDetail.autoReviewModel')}
      description={tr('settings.engines.EngineDetail.autoReviewModelHint')}
      control={
        <Select
          label={tr('settings.engines.EngineDetail.autoReviewModel')}
          mono
          value={value ?? ''}
          onChange={v => onChange(v || null)}
          options={[
            {
              value: '',
              get label() {
                return tr('settings.engines.EngineDetail.useConversationModel')
              },
            },
            ...(value && !models.includes(value) ? [{ value, label: value }] : []),
            ...models.map(m => ({ value: m, label: m })),
          ]}
        />
      }
    />
  )
}

/** 启动方式：「启动」卡片（替换的命令和追加的参数，docs/ui/engine-launch.md）、追加的环境变量（失焦保存） */
function LaunchRows({
  engine: e,
  config,
  onSave,
}: {
  engine: EngineLite
  config: EngineLocalConfig
  onSave: (patch: EngineConfigPatch) => Promise<void>
}) {
  useI18n()
  const [env, setEnv] = useState(envLines(config.env))
  const [error, setError] = useState<string | null>(null)
  const [migrating, setMigrating] = useState(false)
  const [migrated, setMigrated] = useState<string | null>(null)
  // 只在已存的内容真变了、且输入框没被改过时才跟着换：引擎配置每次广播都是新对象，按对象比会把正在写 / 没存进去（格式不对）的内容冲掉
  const saved = envLines(config.env)
  const shown = useRef(saved)
  useEffect(() => {
    // 输入框和上次已存的一致（写法不同但解析结果相同也算）才换成新的
    setEnv(current => {
      const parsed = parseEnvLines(current)
      return !parsed.bad && envLines(parsed.env) === shown.current ? saved : current
    })
    shown.current = saved
  }, [saved])
  const legacy = providerEnvKeys(config.env)
  const migrate = (): void => {
    setMigrating(true)
    setError(null)
    migrateEnv(e.id, config.env, onSave)
      .then(view => setMigrated(view?.name ?? null))
      .catch((err: unknown) => setError((err as Error).message))
      .finally(() => setMigrating(false))
  }

  const save = (patch: EngineConfigPatch): void => {
    setError(null)
    onSave(patch).catch((err: unknown) => setError((err as Error).message))
  }
  const saveEnv = (): void => {
    unsavedEnv.current = false
    const { env: parsed, bad } = parseEnvLines(env)
    if (bad) {
      setError(tr('settings.engines.EngineDetail.thisLineIsNot', { p0: bad }))
      return
    }
    if (envLines(parsed) !== envLines(config.env)) save({ env: parsed })
  }
  // 改了还没离开输入框就关掉设置 / 切走：补存一次（格式不对的照旧不存）
  const unsavedEnv = useUnmountFlush(saveEnv)

  return (
    <>
      <LaunchCard engine={e} config={config} onSave={onSave} />
      <Row
        title={tr('settings.engines.EngineDetail.environmentVariables')}
        description={tr(
          e.id === 'antigravity'
            ? 'settings.engines.EngineDetail.envAntigravity'
            : 'settings.engines.EngineDetail.oneKeyValuePer',
        )}
      >
        <textarea
          value={env}
          data-private="secret"
          onChange={ev => {
            setEnv(ev.target.value)
            unsavedEnv.current = true
          }}
          onBlur={saveEnv}
          rows={4}
          placeholder={e.id === 'antigravity' ? 'GEMINI_API_KEY=…' : 'HTTPS_PROXY=http://127.0.0.1:7890'}
          aria-label={tr('settings.engines.EngineDetail.environmentVariables')}
          className={cn(FIELD, 'resize-y font-mono text-meta')}
          spellCheck={false}
        />
      </Row>
      {legacy.length > 0 && (
        <div className="-mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-warn/30 bg-warn/5 px-3 py-2 text-meta text-fg-secondary">
          <span className="min-w-0 flex-1">
            {tr('customApi.envBanner')}
            <span className="ml-1 font-mono text-fg-muted">{legacy.join(', ')}</span>
          </span>
          <Button variant="outline" disabled={migrating} onClick={migrate}>
            {migrating ? tr('customApi.envMigrating') : tr('customApi.envMigrate')}
          </Button>
        </div>
      )}
      {migrated && (
        <p role="status" className="-mt-1 text-meta text-success">
          {tr('customApi.envMigrated', { p0: migrated })}
        </p>
      )}
      {error && (
        <p role="alert" className="-mt-2 text-meta text-danger">
          {translateMessage(error)}
        </p>
      )}
    </>
  )
}

/** 自动用重置卡的三项：阈值、离恢复太近不用、每周期张数 */
function ResetAutoFields({ value, onChange }: { value: ResetCreditAuto; onChange: (v: ResetCreditAuto) => void }) {
  useI18n()
  const line = (label: string, control: ReactNode) => (
    <div className="flex items-center justify-between gap-4 py-1 text-meta text-fg-secondary">
      <span>{label}</span>
      {control}
    </div>
  )
  return (
    <div>
      {line(
        tr('resetCard.settings.threshold'),
        <Select
          label={tr('resetCard.settings.threshold')}
          value={String(value.threshold)}
          onChange={v => onChange({ ...value, threshold: Number(v) })}
          options={[80, 90, 95, 100].map(p => ({
            value: String(p),
            label: p === 100 ? tr('resetCard.settings.full') : `${p}%`,
          }))}
        />,
      )}
      {line(
        tr('resetCard.settings.minLeft'),
        <Select
          label={tr('resetCard.settings.minLeft')}
          value={String(value.minLeftHours)}
          onChange={v => onChange({ ...value, minLeftHours: Number(v) })}
          options={[0, 12, 24, 48].map(h => ({
            value: String(h),
            label:
              h === 0
                ? tr('resetCard.settings.noLimit')
                : h % 24 === 0
                  ? tr('resetCard.settings.day', { n: h / 24 })
                  : tr('resetCard.settings.hours', { n: h }),
          }))}
        />,
      )}
      {line(
        tr('resetCard.settings.perWeek'),
        <Select
          label={tr('resetCard.settings.perWeek')}
          value={String(value.perWeek)}
          onChange={v => onChange({ ...value, perWeek: Number(v) })}
          options={[1, 2].map(n => ({ value: String(n), label: tr('resetCard.settings.cards', { n }) }))}
        />,
      )}
    </div>
  )
}

/** 一组设置：节标题（x=0 加细线，和其它设置页一样，D436）+ 卡片 */
function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  useI18n()
  return (
    <div className="mt-8">
      <GroupTitle>{title}</GroupTitle>
      {note && <p className="-mt-1 mb-3 text-meta text-fg-faint">{note}</p>}
      <div className="rounded-xl bg-surface px-5 shadow-sm">{children}</div>
    </div>
  )
}

function PredictionRows() {
  const prefs = usePredictionSettings()
  const platform = usePlatform('codex')
  const providers = providersFor(useProviders().providers, 'codex')
  const catalog = useEngineCatalog('codex', prefs.inline)
  const models = new Set([
    ...platformModels(platform.groups),
    ...providers.flatMap(p => p.models.map(m => m.id)),
    ...(catalog?.models ?? []).map(m => m.id),
  ])
  if (prefs.model && prefs.model !== 'same') models.add(prefs.model)
  return (
    <>
      {(['next', 'inline'] as const).map(key => (
        <Row
          key={key}
          title={tr(`prediction.${key}`)}
          description={tr(`prediction.${key}Hint`)}
          control={
            <Switch
              label={tr(`prediction.${key}`)}
              checked={prefs[key]}
              onChange={on => setPrediction({ [key]: on })}
            />
          }
        >
          {key === 'inline' && prefs.inline && (
            <div className="flex flex-wrap gap-3">
              {(
                [
                  ['delay', delays, 'prediction.ms', 'prediction.delay'],
                  ['minimum', minimums, 'prediction.chars', 'prediction.minimum'],
                  ['perMinute', limits, 'prediction.count', 'prediction.limit'],
                ] as const
              ).map(([field, values, unit, title]) => (
                <div key={field} className="min-w-28 flex-1">
                  <div className="mb-1 text-meta text-fg-muted">{tr(title)}</div>
                  <Select
                    label={tr(title)}
                    value={String(prefs[field])}
                    onChange={v => setPrediction({ [field]: Number(v) })}
                    options={values.map(n => ({ value: String(n), label: tr(unit, { n }) }))}
                  />
                </div>
              ))}
            </div>
          )}
        </Row>
      ))}
      {(prefs.next || prefs.inline) && (
        <Row title={tr('prediction.model')} description={tr('prediction.modelHint')}>
          <Select
            label={tr('prediction.model')}
            value={prefs.model}
            onChange={model => setPrediction({ model })}
            options={[
              { value: '', label: tr('prediction.auto') },
              { value: 'same', label: tr('settings.engines.EngineDetail.inputPredictionSame') },
              ...[...models].map(m => ({ value: m, label: m })),
            ]}
          />
        </Row>
      )}
    </>
  )
}

/** 卡片里的一行：左边标题和说明，右边控件；有 children 时控件放在下面（输入框） */
function Row({
  title,
  description,
  hint,
  control,
  children,
}: {
  title: string
  description: string
  hint?: string
  control?: ReactNode
  children?: ReactNode
}) {
  useI18n()
  return (
    <div
      data-setting-title={title}
      className="-mx-2 rounded-md border-t border-line-subtle px-2 py-3.5 first:border-t-0"
    >
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-ui font-medium text-fg">{title}</div>
          <p className="mt-0.5 text-meta text-fg-muted">{description}</p>
          {hint && <p className="mt-1 text-meta text-fg-faint">{hint}</p>}
        </div>
        {control && <div className="shrink-0">{control}</div>}
      </div>
      {children && <div className="mt-2.5">{children}</div>}
    </div>
  )
}

/** 「没找到」的提示：整段能选中复制；里面的安装命令单独成一行等宽字，带复制按钮 */
function InstallMessage({ message }: { message: string }) {
  const { before, command, after } = splitInstallCommand(message)
  if (!command) return <p className="whitespace-pre-line text-warn">{message}</p>
  return (
    <>
      <p className="whitespace-pre-line text-warn">{before}</p>
      <div className="mt-1.5 flex items-center gap-1 rounded-md bg-subtle py-1 pr-1 pl-2.5">
        <code className="min-w-0 flex-1 font-mono text-meta break-all text-fg">{command}</code>
        <CopyButton text={command} iconOnly label={tr('engineJob.copyCommand')} />
      </div>
      {after && <p className="mt-1 whitespace-pre-line text-warn">{after}</p>}
    </>
  )
}
