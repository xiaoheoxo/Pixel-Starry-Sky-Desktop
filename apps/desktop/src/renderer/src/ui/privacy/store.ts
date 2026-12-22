// 直播隐私模式在界面里的状态（docs/ui/stream-privacy.md）：主进程一份，几个窗口都订阅它。放在 ui/ 里，公共组件也能用
import { useMemo, useSyncExternalStore } from 'react'
import {
  DEFAULT_PRIVACY,
  isHidden,
  privateRanges,
  type PrivacyPatch,
  type PrivacyState,
  type PrivacyTopic,
} from '../../../../shared/privacy'

const bridge = typeof window === 'undefined' ? undefined : window.pixelsky?.privacy
let state: PrivacyState = bridge?.initial ?? DEFAULT_PRIVACY
const listeners = new Set<() => void>()
const accept = (next: PrivacyState): void => {
  state = next
  for (const fn of [...listeners]) fn()
}
bridge?.onChange(accept)
// 页面加载到这里订阅之间推来的没人接（启动时正好在这会儿检测到直播软件）：订阅好再取一次
void bridge?.set({}).then(accept, () => undefined)

export const getPrivacy = (): PrivacyState => state
export function subscribePrivacy(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
export const usePrivacy = (): PrivacyState => useSyncExternalStore(subscribePrivacy, getPrivacy, getPrivacy)
/** 这一项现在要不要藏 */
export const useHidden = (topic: PrivacyTopic): boolean =>
  useSyncExternalStore(
    subscribePrivacy,
    () => isHidden(state, topic),
    () => isHidden(state, topic),
  )

/** 这段文字里现在有没有要藏的（画成图、放进 iframe 的，遮挡器够不着，由组件自己盖） */
export const useHasPrivate = (text: string): boolean => {
  const privacy = usePrivacy()
  return useMemo(() => privateRanges(privacy, text).length > 0, [privacy, text])
}

export function setPrivacy(patch: PrivacyPatch): void {
  // 演示（浏览器预览）没有主进程：只改本页
  if (!bridge)
    return accept({
      ...state,
      ...patch,
      hide: { ...state.hide, ...patch.hide },
      allow: { ...state.allow, ...patch.allow },
    })
  // 主进程改完会推回来
  void bridge.set(patch).catch(() => undefined)
}
export const togglePrivacy = (): void => setPrivacy({ on: !state.on })
