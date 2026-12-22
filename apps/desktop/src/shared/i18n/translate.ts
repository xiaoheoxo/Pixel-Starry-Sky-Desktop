import { catalog } from './catalog'
import { systemMessages } from './systemMessages'
import { pluginMessages } from './pluginMessages'
import { sessionMessages } from './sessionMessages'
import { commandMessages } from './commandMessages'
import { codexMessages } from './codexMessages'
import { pixelMessages } from './pixelMessages'
import { ompMessages } from './ompMessages'
import { projectToolsMessages } from './projectToolsMessages'
import { terminalMessages } from './terminalMessages'
import { sidebarMessages } from './sidebarMessages'
import { projectMessages } from './projectMessages'
import { workspaceMessages } from './workspaceMessages'
import { machineMessages, machineErrors } from './machineMessages'
import { channelMessages } from './channelMessages'
import { memberPageMessages } from './memberPageMessages'
import { teamMessages } from './teamMessages'
import { notificationMessages } from './notificationMessages'
import { gitMessages } from './gitMessages'
import { artifactMessages } from './artifactMessages'
import { errorMessages } from './errorMessages'
import { contentMessages } from './contentMessages'
import { branchMessages } from './branchMessages'
import { branchMergeMessages } from './branchMergeMessages'
import { updateMessages } from './updateMessages'
import { privacyMessages } from './privacyMessages'
import { customApiMessages } from './customApiMessages'
import { logMessages } from './logMessages'
import { feedbackMessages } from './feedbackMessages'
import { quotaEstimateMessages } from './quotaEstimateMessages'
import { trayMessages } from './trayMessages'
import { mobileMessages } from './mobileMessages'
import { imMessages } from './imMessages'
import { editorMessages } from './editorMessages'
import { codingMessages } from './codingMessages'
import { attachmentMessages } from './attachmentMessages'
import { boardMessages } from './boardMessages'
import { aiMessages } from './aiMessages'
import { contextMessages } from './contextMessages'
import { costMessages } from './costMessages'
import { longConversationMessages } from './longConversationMessages'
import { storageMessages } from './storageMessages'
import { dataLocationMessages } from './dataLocationMessages'
import { voiceMessages } from './voiceMessages'
import { settingsReorgMessages } from './settingsReorgMessages'
import { tabMenuMessages } from './tabMenuMessages'
import { minimalModeMessages } from './minimalModeMessages'
import { customThemeMessages } from './customThemeMessages'
import { imageViewerMessages } from './imageViewerMessages'
import { exportMessages } from './exportMessages'
import { mermaidMessages } from './mermaidMessages'
import { modelChannelMessages } from './modelChannelMessages'
import { dotMessages } from './dotMessages'
import { fullAccessMessages } from './fullAccessMessages'
import { planModeMessages } from './planModeMessages'
import { teamRunMessages } from './teamRunMessages'
import { leadWakeMessages } from './leadWakeMessages'
import { teammateMessages } from './teammateMessages'
import { inboxMessages } from './inboxMessages'
import { htmlPreviewMessages } from './htmlPreviewMessages'
import { portPreviewMessages } from './portPreviewMessages'
import { tipsMessages } from './tipsMessages'
import { recoveryMessages } from './recoveryMessages'
import { pathClickMessages } from './pathClickMessages'
import { contextMenuMessages } from './contextMenuMessages'
import { subagentMessages } from './subagentMessages'
import { subagentStopMessages } from './subagentStopMessages'
import { subagentRouteMessages } from './subagentRouteMessages'
import { connectorsMessages } from './connectorsMessages'
import { accountMessages } from './accountMessages'
import { progressLineMessages } from './progressLineMessages'
import { subagentNavMessages } from './subagentNavMessages'
import { usageCostCardMessages } from './usageCostCardMessages'
import { traceHistoryMessages } from './traceHistoryMessages'
import { wslMessages } from './wslMessages'
import { extensionCenterMessages } from './extensionCenterMessages'
import { glassMessages } from './glassMessages'
import { extstoreInstalledMessages } from './extstoreInstalledMessages'
import { extstorePublishMessages } from './extstorePublishMessages'
import { fileIconMessages } from './fileIconMessages'
import { extGrammarMessages } from './extGrammarMessages'
import { editorThemeMessages } from './editorThemeMessages'
import { extSnippetMessages } from './extSnippetMessages'
import { extTaskMessages } from './extTaskMessages'
import { promptMessages } from './promptMessages'
import { resumeMessages } from './resumeMessages'
import { appCommandMessages } from './appCommandMessages'
import { onboardingMessages } from './onboardingMessages'
import { systemProxyMessages } from './systemProxyMessages'
import { idleReleaseMessages } from './idleReleaseMessages'
import { approvalMessages } from './approvalMessages'
import { extstoreDetailMessages } from './extstoreDetailMessages'
import { settingsWindowMessages } from './settingsWindowMessages'
import { goalMessages } from './goalMessages'
import { overviewMessages } from './overviewMessages'
import { aiReviewMessages } from './aiReviewMessages'
import { viewModeMessages } from './viewModeMessages'
import { channelLandMessages } from './channelLandMessages'
import { channelUsageMessages } from './channelUsageMessages'
import { channelCanvasMessages } from './channelCanvasMessages'
import { channelSlashMessages } from './channelSlashMessages'
import { channelMiscMessages } from './channelMiscMessages'
import { agentsSettingsMessages } from './agentsSettingsMessages'
import { channelLimitsMessages } from './channelLimitsMessages'
import { channelWorkspaceMessages } from './channelWorkspaceMessages'
import { channelLandUiMessages } from './channelLandUiMessages'
import { wakeupMessages } from './wakeupMessages'
import { runnerMessages } from './runnerMessages'
import { prAutofixMessages } from './prAutofixMessages'
import { mdAnnotateMessages } from './mdAnnotateMessages'
import { officeViewMessages } from './officeViewMessages'
import { prWorkspaceMessages } from './prWorkspaceMessages'
import { replaceCodedErrors } from '@pixelsky/protocol'
import type { Locale } from './messages'

export const allMessages = {
  ...catalog,
  ...systemMessages,
  ...pluginMessages,
  ...sessionMessages,
  ...commandMessages,
  ...codexMessages,
  ...pixelMessages,
  ...ompMessages,
  ...projectToolsMessages,
  ...terminalMessages,
  ...sidebarMessages,
  ...projectMessages,
  ...workspaceMessages,
  ...machineMessages,
  ...machineErrors,
  ...wslMessages,
  ...channelMessages,
  ...memberPageMessages,
  ...teamMessages,
  ...notificationMessages,
  ...gitMessages,
  ...artifactMessages,
  ...errorMessages,
  ...contentMessages,
  ...branchMessages,
  ...branchMergeMessages,
  ...updateMessages,
  ...privacyMessages,
  ...customApiMessages,
  ...logMessages,
  ...feedbackMessages,
  ...quotaEstimateMessages,
  ...trayMessages,
  ...mobileMessages,
  ...imMessages,
  ...editorMessages,
  ...codingMessages,
  ...attachmentMessages,
  ...boardMessages,
  ...aiMessages,
  ...contextMessages,
  ...costMessages,
  ...longConversationMessages,
  ...storageMessages,
  ...dataLocationMessages,
  ...voiceMessages,
  ...settingsReorgMessages,
  ...tabMenuMessages,
  ...minimalModeMessages,
  ...customThemeMessages,
  ...imageViewerMessages,
  ...exportMessages,
  ...mermaidMessages,
  ...modelChannelMessages,
  ...dotMessages,
  ...fullAccessMessages,
  ...planModeMessages,
  ...teamRunMessages,
  ...leadWakeMessages,
  ...teammateMessages,
  ...inboxMessages,
  ...htmlPreviewMessages,
  ...portPreviewMessages,
  ...tipsMessages,
  ...recoveryMessages,
  ...pathClickMessages,
  ...contextMenuMessages,
  ...subagentMessages,
  ...subagentStopMessages,
  ...subagentRouteMessages,
  ...connectorsMessages,
  ...accountMessages,
  ...progressLineMessages,
  ...subagentNavMessages,
  ...usageCostCardMessages,
  ...traceHistoryMessages,
  ...extensionCenterMessages,
  ...glassMessages,
  ...extstoreInstalledMessages,
  ...extstorePublishMessages,
  ...fileIconMessages,
  ...extGrammarMessages,
  ...editorThemeMessages,
  ...extSnippetMessages,
  ...extTaskMessages,
  ...promptMessages,
  ...resumeMessages,
  ...appCommandMessages,
  ...onboardingMessages,
  ...systemProxyMessages,
  ...idleReleaseMessages,
  ...approvalMessages,
  ...extstoreDetailMessages,
  ...settingsWindowMessages,
  ...goalMessages,
  ...overviewMessages,
  ...aiReviewMessages,
  ...viewModeMessages,
  ...channelLandMessages,
  ...channelUsageMessages,
  ...channelCanvasMessages,
  ...channelSlashMessages,
  ...channelMiscMessages,
  ...agentsSettingsMessages,
  ...channelLimitsMessages,
  ...channelWorkspaceMessages,
  ...channelLandUiMessages,
  ...wakeupMessages,
  ...runnerMessages,
  ...prAutofixMessages,
  ...mdAnnotateMessages,
  ...officeViewMessages,
  ...prWorkspaceMessages,
}
export type TranslationKey = keyof typeof allMessages

const sourceKeys = new Map<string, TranslationKey>()
const englishKeys = new Map<string, TranslationKey>()
for (const [key, value] of Object.entries(allMessages)) {
  if (!sourceKeys.has(value.zh)) sourceKeys.set(value.zh, key as TranslationKey)
  if (!englishKeys.has(value.en)) englishKeys.set(value.en, key as TranslationKey)
}
export function translateTextFor(language: Locale, value: string): string {
  const key = sourceKeys.get(value) ?? (language === 'zh-CN' ? englishKeys.get(value) : undefined)
  return key ? allMessages[key][language === 'en-US' ? 'en' : 'zh'] : value
}

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// 只用宿主 / 功能消息做动态匹配：catalog 是界面标签（日期、时长、计数，如「{p0}/{p1}」「{p0}s」「{p0} requests」），
// 拿来匹配引擎原文会改坏它（「Reconnecting... 3/5」→「3月5日」、「Too many requests」→「请求 Too many 次」）。
// 固定文字太少的模板（如「{action}: {icon}」）同样几乎能匹配任何文本，也不参与。
const literalChars = (text: string): number => text.replace(/\{\w+\}/g, '').match(/[\p{L}\p{N}]/gu)?.length ?? 0
const patterns = Object.entries(allMessages)
  // customTheme：「{name} 副本」这类只有界面自己用，拿去匹配引擎原文会把 Failed to copy 改成 Failed to 副本；
  // overview 同理：「{count} connected」会把 Server connected 改成 Server 个已连接；
  // 事项唤醒的界面标签也是（「Daily {time}」会把 Daily limit reached 改成「每天 limit reached」），只留主进程的报错和取消原因
  .filter(
    ([key]) =>
      !(key in catalog) &&
      !key.startsWith('customTheme.') &&
      !key.startsWith('overview.') &&
      !(key.startsWith('wakeup.') && !key.startsWith('wakeup.error.') && !key.startsWith('wakeup.note.')),
  )
  .map(([, message]) => message)
  .flatMap(message => {
    if (!/\{\w+\}/.test(message.zh)) return []
    return (['zh', 'en'] as const)
      .filter(from => literalChars(message[from]) >= 3)
      .map(from => {
        const names: string[] = []
        let cursor = 0,
          pattern = '^'
        for (const match of message[from].matchAll(/\{(\w+)\}/g)) {
          pattern += escapeRegex(message[from].slice(cursor, match.index)) + '([\\s\\S]*?)'
          cursor = match.index + match[0].length
          names.push(match[1])
        }
        pattern += escapeRegex(message[from].slice(cursor)) + '$'
        return { regex: new RegExp(pattern), names, message }
      })
  })
/** 仅用于宿主错误、状态和系统通知，不应用于消息正文或文件内容。语言必须显式传入（renderer 的 core.ts 另有默认当前语言的封装）。 */
export function translateMessage(input: string | null | undefined, language: Locale): string {
  const value = input ?? ''
  // 带代码的宿主错误（codedError）：按 errors.<code> 查词典并代入参数；不认识的代码显示代码本身
  const coded = replaceCodedErrors(value, ({ code, params }) => {
    const message = (allMessages as Record<string, { zh: string; en: string } | undefined>)[`errors.${code}`]
    if (!message) return code
    return message[language === 'en-US' ? 'en' : 'zh'].replace(/\{(\w+)\}/g, (_, name: string) =>
      String(params[name] ?? ''),
    )
  })
  if (coded !== value) return coded
  const known = translateTextFor(language, value)
  if (known !== value || sourceKeys.has(value) || englishKeys.has(value)) return known
  for (const pattern of patterns) {
    const match = pattern.regex.exec(value)
    if (!match) continue
    const params = Object.fromEntries(pattern.names.map((name, i) => [name, match[i + 1]]))
    return pattern.message[language === 'en-US' ? 'en' : 'zh'].replace(
      /\{(\w+)\}/g,
      (_, name: string) => params[name] ?? '',
    )
  }
  return value
}
