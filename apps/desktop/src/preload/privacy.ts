import type { PrivacyPatch, PrivacyState } from '../shared/privacy'

/** 直播隐私模式（docs/ui/stream-privacy.md） */
export interface PrivacyBridge {
  /** 页面加载那一刻的状态：同步给，第一帧就不会露出来 */
  initial: PrivacyState
  set(patch: PrivacyPatch): Promise<PrivacyState>
  onChange(callback: (state: PrivacyState) => void): () => void
}
