// 提示音（docs/ui/notifications.md §2「提示音」，D409、D410）：内置的几种现合成，不带音频文件；
// 用户导入的音频存在 IndexedDB（偏好里只记 id 和名字），播放时最多放前 5 秒。
import {
  BUILTIN_SOUNDS,
  SYSTEM_SOUND,
  type BuiltinSound,
  type CustomSound,
  type NotificationKind,
  type NotificationPrefs,
} from './policy'

/** 一个音：频率 Hz、开始秒、时长秒、波形、滑到的频率（0 不滑）、相对音量 */
type Note = [freq: number, at: number, dur: number, type?: OscillatorType, glide?: number, level?: number]
const NOTES: Record<BuiltinSound, Note[]> = {
  crisp: [
    [880, 0, 0.35],
    [1175, 0.12, 0.35],
  ],
  soft: [
    [523, 0, 0.6],
    [784, 0, 0.6, 'sine', 0, 0.35],
  ],
  dingdong: [
    [988, 0, 0.4],
    [784, 0.22, 0.55],
  ],
  triple: [
    [659, 0, 0.22],
    [784, 0.11, 0.22],
    [1047, 0.22, 0.4],
  ],
  drop: [[1400, 0, 0.16, 'sine', 500]],
  wood: [
    [620, 0, 0.09, 'triangle'],
    [620, 0.14, 0.09, 'triangle'],
  ],
}

export const MAX_SOUND_BYTES = 2 * 1024 * 1024
const MAX_PLAY_MS = 5000

let audio: AudioContext | undefined
const context = (): AudioContext => (audio ??= new AudioContext())

function synth(id: BuiltinSound, volume: number): void {
  const ctx = context()
  void ctx.resume()
  const now = ctx.currentTime
  for (const [freq, at, dur, type = 'sine', glide = 0, level = 1] of NOTES[id]) {
    const osc = ctx.createOscillator(),
      gain = ctx.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(freq, now + at)
    if (glide) osc.frequency.exponentialRampToValueAtTime(glide, now + at + dur)
    gain.gain.setValueAtTime(0.0001, now + at)
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.25 * level * volume), now + at + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + at + dur)
    osc.connect(gain).connect(ctx.destination)
    osc.start(now + at)
    osc.stop(now + at + dur + 0.05)
  }
}

/* ---------- 导入的音频 ---------- */

function store<T>(
  mode: IDBTransactionMode,
  fn: (files: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('pixelsky.sounds', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('files')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('files', mode)
      const req = fn(tx.objectStore('files'))
      tx.oncomplete = () => {
        db.close()
        resolve(req ? req.result : undefined)
      }
      tx.onerror = () => {
        db.close()
        reject(tx.error)
      }
    }
  })
}

/** 导入失败的原因：界面按它写提示 */
export type ImportError = 'tooLarge' | 'notAudio'

/** 存一份到应用自己的数据里；不是能解码的音频、超过 2 MB 的不收 */
export async function importSound(file: File): Promise<CustomSound | ImportError> {
  if (file.size > MAX_SOUND_BYTES) return 'tooLarge'
  try {
    await context().decodeAudioData(await file.arrayBuffer())
  } catch {
    return 'notAudio'
  }
  const id = `own-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  await store('readwrite', files => files.put(file, id))
  return { id, name: file.name.replace(/\.[^.]+$/, '').slice(0, 60) || file.name }
}

const urls = new Map<string, string>()

export function removeSound(id: string): void {
  const url = urls.get(id)
  if (url) URL.revokeObjectURL(url)
  urls.delete(id)
  void store('readwrite', files => files.delete(id)).catch(() => {})
}

let playing: HTMLAudioElement | undefined

async function playFile(id: string, volume: number): Promise<void> {
  let url = urls.get(id)
  if (!url) {
    const blob = await store<Blob>('readonly', files => files.get(id) as IDBRequest<Blob>)
    // 文件不在了（别的窗口删掉、数据被清）：响默认的，不能没声音
    if (!blob) return synth('crisp', volume)
    url = URL.createObjectURL(blob)
    urls.set(id, url)
  }
  playing?.pause()
  const el = (playing = new Audio(url))
  el.volume = volume
  await el.play()
  setTimeout(() => el.pause(), MAX_PLAY_MS)
}

/** 播放一种声音；「系统声音」没法单独播放，用「清脆」代替 */
export function playSound(id: string, volume: number): void {
  try {
    if (BUILTIN_SOUNDS.includes(id as BuiltinSound)) synth(id as BuiltinSound, volume)
    else if (id === SYSTEM_SOUND) synth('crisp', volume)
    else void playFile(id, volume).catch(() => {})
  } catch {
    // 没有音频设备：不响就是了
  }
}

/**
 * 一条提醒该怎么响。toast：这次弹了系统通知。返回系统通知要不要带系统的声音：
 * 选「系统声音」时弹通知由系统响（没弹通知时应用响「清脆」）；选了别的应用自己响，系统通知静音。
 */
export function ring(prefs: NotificationPrefs, kind: NotificationKind, toast: boolean): boolean {
  if (!prefs.sound) return false
  const id = prefs.sounds[kind]
  if (id === SYSTEM_SOUND && toast) return true
  playSound(id, prefs.volume)
  return false
}
