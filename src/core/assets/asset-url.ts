import type { IconCategory } from '../prototypes/db'

/**
 * URLs of the `factorio-asset://` protocol (docs/spec/03-game-assets.md § Asset protocol):
 *
 *   factorio-asset://icons/<category>/<name>.png   icon from the prototype cache
 *   factorio-asset://data/<mod>/<path>[?v=<key>]   file of a built-in or downloaded mod
 *
 * Built and parsed here so the renderer (builder) and main process (parser) agree.
 */
export const ASSET_SCHEME = 'factorio-asset'

/**
 * Icon URL. `version` (`assetVersion`) goes into the query, so icons of other
 * game data get other URLs: responses are cached as immutable, and so are the
 * renderer's textures, both by URL.
 */
export function iconUrl(category: IconCategory, name: string, version?: string): string {
  const query = version ? `?v=${encodeURIComponent(version)}` : ''
  return `${ASSET_SCHEME}://icons/${category}/${encodeURIComponent(name)}.png${query}`
}

/**
 * A short key for one set of game data (format, game version and mods), for
 * `iconUrl`: FNV-1a over the fields, in base 36.
 */
export function assetVersion(db: {
  formatVersion: number
  gameVersion: string
  mods: readonly { name: string; version: string }[]
}): string {
  const text = [db.formatVersion, db.gameVersion, ...db.mods.map((m) => `${m.name}@${m.version}`)]
  return fnv1a36(text.join('|'))
}

function fnv1a36(text: string): string {
  let hash = 0x811c9dc5
  for (const ch of text) {
    hash ^= ch.codePointAt(0)!
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36)
}

/**
 * `?v=` keys for data URLs of downloaded mods, by mod name, from their version:
 * a mod update gives new URLs, not stale textures cached as immutable. Built-in
 * mods get none (they change only with the install).
 */
export function modVersionKeys(
  mods: readonly { name: string; version: string; downloaded?: true }[]
): ReadonlyMap<string, string> {
  return new Map(mods.filter((m) => m.downloaded).map((m) => [m.name, fnv1a36(m.version)]))
}

/** Adds the `?v=` key of a downloaded mod to its data URL; other URLs come back unchanged. */
export function versionedDataUrl(url: string, keys: ReadonlyMap<string, string>): string {
  if (keys.size === 0 || url.includes('?')) return url
  const prefix = `${ASSET_SCHEME}://data/`
  if (!url.startsWith(prefix)) return url
  const key = keys.get(url.slice(prefix.length, url.indexOf('/', prefix.length)))
  return key ? `${url}?v=${key}` : url
}

/** `__base__/graphics/entity/x.png` → `factorio-asset://data/base/graphics/entity/x.png`. */
export function dataUrl(factorioPath: string): string | null {
  const match = /^__([a-z0-9_-]+)__\/(.+)$/i.exec(factorioPath)
  if (!match) return null
  const segments = match[2]!.split('/').map(encodeURIComponent).join('/')
  return `${ASSET_SCHEME}://data/${match[1]}/${segments}`
}

export type AssetRequest =
  { root: 'icons'; segments: string[] } | { root: 'data'; mod: string; segments: string[] }

/**
 * Parses an asset URL into path segments, rejecting anything that could escape
 * its root: `..`, `.`, empty segments, backslashes, drive letters, NUL. The
 * main process still checks the resolved path (and symlinks) before reading.
 */
export function parseAssetUrl(url: string): AssetRequest | null {
  // Parsed by hand: `URL` is a DOM/Node global, not available in src/core.
  // The only query allowed is the version key (`iconUrl`, `versionedDataUrl`), which the path ignores.
  const match = /^factorio-asset:\/\/([a-z]+)(\/[^?#]*)(?:\?v=[a-z0-9]{1,16})?$/i.exec(url)
  if (!match) return null
  const parsed = { hostname: match[1]!.toLowerCase(), pathname: match[2]! }
  let segments: string[]
  try {
    segments = parsed.pathname.split('/').slice(1).map(decodeURIComponent)
  } catch {
    return null
  }
  const safe = segments.every(
    (s) => s.length > 0 && s !== '.' && s !== '..' && !/[/\\:\0]/.test(s) && !s.startsWith('~')
  )
  if (!safe || segments.length === 0) return null
  if (!/\.(png|jpg)$/i.test(segments[segments.length - 1]!)) return null

  if (parsed.hostname === 'icons') return segments.length === 2 ? { root: 'icons', segments } : null
  if (parsed.hostname === 'data') {
    const [mod, ...rest] = segments
    if (!mod || !/^[a-z0-9_-]+$/i.test(mod) || rest.length === 0) return null
    return { root: 'data', mod, segments: rest }
  }
  return null
}
