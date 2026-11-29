import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface SessionRequestKey {
  packId: string
  sourceId: string
  requestId: string
}

export type SessionRequestProgress =
  | { phase: 'prepared'; targetId: string | null }
  | { phase: 'created'; targetId: string }
  | { phase: 'delivering'; targetId: string }
  | { phase: 'finished'; targetId: string; delivered: boolean }

interface CreationInfo {
  projectId: string
  hasFirstMessage: boolean
}

interface StoredRequest {
  version: 1
  inputHash: string
  progress: SessionRequestProgress
  creation?: CreationInfo
}

const hash = (value: string): string => createHash('sha256').update(value).digest('hex')
const requestPattern = /^[A-Za-z0-9_-]{1,128}$/
const phases = ['prepared', 'created', 'delivering', 'finished']

export class ExtensionSessionReceipts {
  constructor(private readonly root: string) {}

  id(key: SessionRequestKey): string {
    if (!requestPattern.test(key.requestId)) throw new Error('无效的请求 ID')
    return `ext-${hash(JSON.stringify([key.packId, key.sourceId, key.requestId]))}`
  }

  read(key: SessionRequestKey): SessionRequestProgress | null {
    const stored = this.load(this.id(key))
    return stored && !stored.creation ? stored.progress : null
  }

  readCreation(key: SessionRequestKey): (CreationInfo & { progress: SessionRequestProgress }) | null {
    const stored = this.load(this.id(key))
    return stored?.creation ? { ...stored.creation, progress: stored.progress } : null
  }

  begin(
    key: SessionRequestKey,
    canonicalInput: string,
    targetId: string | null,
    creation?: CreationInfo,
  ): { id: string; isNew: boolean; progress: SessionRequestProgress } {
    const id = this.id(key)
    const inputHash = hash(canonicalInput)
    const prior = this.load(id)
    if (prior) {
      if (prior.inputHash !== inputHash || !!prior.creation !== !!creation)
        throw new Error('请求 ID 已被不同的内容使用')
      return { id, isNew: false, progress: prior.progress }
    }
    const progress = { phase: 'prepared', targetId } as const
    this.save(id, { version: 1, inputHash, progress, ...(creation ? { creation } : {}) })
    return { id, isNew: true, progress }
  }

  advance(key: SessionRequestKey, previous: SessionRequestProgress, next: SessionRequestProgress): void {
    const id = this.id(key)
    const prior = this.load(id)
    if (
      !prior ||
      prior.progress.phase !== previous.phase ||
      prior.progress.targetId !== previous.targetId ||
      prior.progress.phase === 'finished' ||
      phases.indexOf(next.phase) <= phases.indexOf(previous.phase) ||
      (previous.targetId !== null && previous.targetId !== next.targetId)
    )
      throw new Error('请求回执状态已改变')
    this.save(id, { ...prior, progress: next })
  }

  private load(id: string): StoredRequest | null {
    let text: string
    try {
      text = readFileSync(join(this.root, `${id}.json`), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    const raw = JSON.parse(text) as StoredRequest
    const progress = raw?.progress
    if (
      raw?.version !== 1 ||
      typeof raw.inputHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(raw.inputHash) ||
      !progress ||
      !phases.includes(progress.phase) ||
      !(typeof progress.targetId === 'string' || (progress.phase === 'prepared' && progress.targetId === null)) ||
      (progress.phase === 'finished' && typeof progress.delivered !== 'boolean') ||
      (raw.creation !== undefined &&
        (!raw.creation ||
          typeof raw.creation.projectId !== 'string' ||
          typeof raw.creation.hasFirstMessage !== 'boolean' ||
          !progress.targetId))
    )
      throw new Error('回执无法校验；请先核对原请求')
    return raw
  }

  private save(id: string, request: StoredRequest): void {
    mkdirSync(this.root, { recursive: true })
    const temp = join(this.root, `${id}.${randomUUID()}.tmp`)
    try {
      writeFileSync(temp, JSON.stringify(request), { flag: 'wx', flush: true, mode: 0o600 })
      renameSync(temp, join(this.root, `${id}.json`))
    } finally {
      rmSync(temp, { force: true })
    }
  }
}
