// 演示数据汇总：只由 main.tsx 在演示模式下动态加载，装进 data/demo.ts（docs/restructure.md §9.3）
import { DEMO_IMAGES } from './pixelSprites'
import type { DemoSource } from '@/data/demo'
import { demoAccount } from './account'
import { demoArtifactChanges, demoArtifactPreview, demoArtifacts } from './artifacts'
import { demoContext } from './context'
import { demoQuota } from './quota'
import {
  animateCompaction,
  animateAutoFold,
  animateChangesBar,
  animateSteps,
  animateStreaming,
  showcaseSnapshots,
  showcaseSubagentTranscript,
  showcaseSubagentUsage,
  showcaseTaskOutput,
} from './conversations'
import { codingSnapshots } from './coding'
import { workbenchSnapshots } from './workbench'
import { demo, demoIdleDays } from './demo'
import { DEMO_EDITOR_STATE, DEMO_FILES, demoDirectory, demoDocument } from './files'
import { demoGitBranches, demoGitDiff, demoGitHistory, demoGitModules, demoGitStatus } from './git'
import { demoExtStore } from './extStore'
import { demoInbox, demoScheduledSessions } from './inbox'
import { demoConnectors } from './connectors'
import { demoAiReviewFindings, demoSessionChecks } from './checks'
import { demoAccounts } from './accounts'
import { statusDemoInbox, statusDemoSessionState } from './statusDemo'
import { demoPrs } from './prs'
import { demoMachines, demoMachineProjects, demoMachineWorkspaces } from './machines'
import { DemoTuiPanel } from './DemoTuiPanel'
import { demoBoardTasks } from './board'
import {
  demoAgyCatalog,
  demoEngineCatalog,
  demoCodexCatalog,
  demoApprovalRules,
  demoEngineConfig,
  demoEngineStatus,
  demoPlatformGroups,
  demoPlatformKeys,
  demoCcSwitch,
  demoProviders,
} from './platform'
import {
  demoToolBrowser,
  demoToolBrowserIssues,
  demoToolCopies,
  demoToolEnvironment,
  demoToolRunTasks,
  demoToolTasks,
} from './projectTools'
import { demoRemoteCalls } from './remoteCalls'
import { demoSearchProjects, searchDemo } from './search'
import { demoSessions } from './sessionLifecycle'
import { demoRewindPreview, demoSideAnswer } from './branch'
import { codexResumeSnapshots, demoNativeSessions } from './native'
import { codexFlowSnapshots } from './codexFlow'
import { demoTerminalOutput, demoTerminalProfiles } from './terminal'
import { demoStore } from './store'
import { createDemoCheckout } from './checkout'
import { demoUsageRecords } from './usage'

const demoCheckout = createDemoCheckout(demoAccount, demoStore)

export const demoSource: DemoSource = {
  appData: demo,
  account: demoAccount,
  store: demoStore,
  checkout: demoCheckout,
  platformGroups: demoPlatformGroups,
  platformKeys: demoPlatformKeys,
  providers: demoProviders,
  ccSwitch: demoCcSwitch,
  engines: {
    status: demoEngineStatus,
    approvalRules: demoApprovalRules,
    catalog: demoEngineCatalog,
    codexCatalog: demoCodexCatalog,
    agyCatalog: demoAgyCatalog,
    config: demoEngineConfig,
  },
  artifacts: { response: demoArtifacts, changes: demoArtifactChanges, preview: demoArtifactPreview },
  context: demoContext,
  quota: demoQuota(),
  files: {
    contents: DEMO_FILES,
    images: DEMO_IMAGES,
    editorState: DEMO_EDITOR_STATE,
    directory: demoDirectory,
    document: demoDocument,
  },
  git: {
    status: demoGitStatus,
    branches: demoGitBranches,
    modules: demoGitModules,
    diff: demoGitDiff,
    history: demoGitHistory,
  },
  extStore: demoExtStore,
  inbox: [...demoInbox, ...statusDemoInbox],
  sessionStatus: statusDemoSessionState,
  prs: demoPrs,
  sessionChecks: demoSessionChecks,
  aiReviewFindings: demoAiReviewFindings,
  machines: demoMachines,
  machineProjects: demoMachineProjects,
  machineWorkspaces: demoMachineWorkspaces,
  tuiPanel: DemoTuiPanel,
  boardTasks: demoBoardTasks,
  scheduledSessions: demoScheduledSessions,
  connectors: demoConnectors,
  accounts: demoAccounts,
  projectTools: {
    tasks: demoToolTasks,
    runTasks: demoToolRunTasks,
    environment: demoToolEnvironment,
    copies: demoToolCopies,
    browser: demoToolBrowser,
    browserIssues: demoToolBrowserIssues,
  },
  remoteCalls: demoRemoteCalls,
  usageRecords: demoUsageRecords,
  search: { projects: demoSearchProjects, run: searchDemo },
  terminal: { profiles: demoTerminalProfiles, output: demoTerminalOutput },
  sessions: demoSessions,
  idleDays: demoIdleDays,
  conversations: {
    snapshots: {
      ...showcaseSnapshots,
      ...workbenchSnapshots,
      ...codingSnapshots,
      ...codexResumeSnapshots,
      ...codexFlowSnapshots,
    },
    subagentTranscript: showcaseSubagentTranscript,
    subagentUsage: showcaseSubagentUsage,
    taskOutput: showcaseTaskOutput,
    rewindPreview: demoRewindPreview,
    sideAnswer: demoSideAnswer,
    nativeSessions: demoNativeSessions,
    animate: update => {
      animateCompaction(update)
      animateSteps(update)
      animateStreaming(update)
      animateAutoFold(update)
      animateChangesBar(update)
    },
  },
}
