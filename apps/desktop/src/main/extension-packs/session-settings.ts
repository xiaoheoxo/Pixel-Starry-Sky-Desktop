import { isExtId, type ExtSessionToolSettings } from '@pixelsky/protocol'
import { parseCreationDefaults } from '../engine/extension-session-selection'

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function parseSessionToolSettings(raw: unknown): ExtSessionToolSettings | null {
  if (
    !object(raw) ||
    !isExtId(raw.packId) ||
    raw.apiVersion !== 1 ||
    Object.hasOwn(raw, 'grants') ||
    typeof raw.allowRead !== 'boolean' ||
    typeof raw.allowSend !== 'boolean'
  )
    return null
  try {
    const defaults = raw.creationDefaults
    const route = object(defaults) ? defaults.route : undefined
    if (defaults !== null && (!object(defaults) || !object(route))) return null
    const creationDefaults =
      object(defaults) && object(route)
        ? parseCreationDefaults(defaults.engine, route.kind, route.id, defaults.model, defaults.effort)
        : null
    return { packId: raw.packId, apiVersion: 1, allowRead: raw.allowRead, allowSend: raw.allowSend, creationDefaults }
  } catch {
    return null
  }
}
