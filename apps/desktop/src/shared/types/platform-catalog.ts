export interface PlatformGroupInfo {
  /** 云端 0.3.49 起给 Codex / Claude Code 的分组也写 omp（跟着自动给，docs/omp-engine.md §20） */
  supported_engines?: Array<'claude' | 'codex' | 'pixel' | 'omp' | 'antigravity'>
  supported_apis?: string[]
  id: string
  name: string
  description: string
  platform: string
  rate_multiplier: number
  billing_source: string
  models: string[]
  /** 这条线路按「扣费用的 Key」会记在哪把 Key 上（只有名字）；旧云端没有这个字段（docs/ui/platform-key-mode.md） */
  key?: PlatformGroupKey | null
  /**
   * 生图每张单价（美元，没乘倍率；0 是这一档没配）。只有能生图的分组（supported_apis 里有 images）才有；
   * 旧云端没有（docs/ui/image-gen.md §6.5）
   */
  image_prices?: { '1k': number; '2k': number; '4k': number }
  /** 管理员给线路写的一句话说明（≤ 60 字），线路菜单有它就不显示分组描述；旧云端、没设时没有（docs/ui/route-intro.md） */
  note?: string
  /** 线路角标；旧云端、没设时没有 */
  badge?: PlatformGroupBadge
  /** 管理员实测后勾的「能听音频」：Codex 可以直接发音频；旧云端、没勾时没有（docs/ui/codex-audio-input.md §5） */
  audio_input?: true
}

/** 线路角标：推荐 / 新 / 内测（云端 published_groups.badge） */
export type PlatformGroupBadge = 'recommended' | 'new' | 'beta'

/** 线路当前扣费的 Key：own 为 true 是用户自己在网站上建的，否则是客户端专用的托管 Key */
export interface PlatformGroupKey {
  name: string
  own: boolean
}

/** 平台额度的扣费 Key：自动（客户端专用的托管 Key，默认）/ 我的 Key（用户自己建的，没有时用托管 Key） */
export type PlatformKeyMode = 'auto' | 'own'

/**
 * 读平台目录时「连不上云端」的错误带这个标记（main/platform/platform.ts 的 jsonRequest）：
 * 界面只在这种情况下沿用上次的线路；云端明确拒绝（分组没公开、没有可用的 Key）照常显示错误
 */
export const PLATFORM_OFFLINE = 'PLATFORM_OFFLINE'
