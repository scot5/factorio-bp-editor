import { protocol } from 'electron'
import { existsSync, realpathSync } from 'fs'
import { readFile } from 'fs/promises'
import { isAbsolute, join, relative, resolve } from 'path'
import { ASSET_SCHEME, parseAssetUrl, type AssetRequest } from '@core/assets'
import type { ModLocation } from './factorio'
import type { ModZips } from './mod-zip'

/**
 * The `factorio-asset://` protocol. See docs/spec/03-game-assets.md § Asset protocol.
 * Serves files only from the prototype cache's icon folder, the install's
 * `data/<mod>` folders and the enabled downloaded mods (folders and zips).
 */

export interface AssetRoots {
  /** `<cache>/icons`, or null before game data is loaded. */
  icons: string | null
  /** `<install>/data`, or null without an install. */
  data: string | null
  /** Enabled downloaded mods by name, where found. */
  mods?: ReadonlyMap<string, ModLocation>
}

/** Must run before `app` is ready. */
export function registerAssetScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: ASSET_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
    }
  ])
}

/**
 * Resolves a request to a file inside its root, or null. Checks the joined path
 * and, when the file exists, its real path (so symlinks cannot leave the root).
 */
export function resolveAssetPath(request: AssetRequest, roots: AssetRoots): string | null {
  const root = request.root === 'icons' ? roots.icons : dataRoot(request.mod, roots)
  if (!root) return null
  const target = resolve(root, ...request.segments)
  if (!isInside(root, target)) return null
  try {
    const realRoot = realpathSync(root)
    const realTarget = realpathSync(target)
    if (!isInside(realRoot, realTarget)) return null
  } catch {
    return null // missing file (or root)
  }
  return target
}

/**
 * The folder of a mod: the install's `data/<mod>`, else an enabled downloaded
 * mod's folder. Null for a zip (see `readAsset`) and for other mods.
 */
function dataRoot(mod: string, roots: AssetRoots): string | null {
  if (!/^[a-z0-9_-]+$/i.test(mod)) return null
  if (roots.data) {
    const builtin = join(roots.data, mod)
    if (existsSync(builtin)) return builtin
  }
  const location = roots.mods?.get(mod)
  return location?.kind === 'folder' ? location.path : null
}

/**
 * The bytes of a requested file, or null (not found, outside its root, a
 * disabled mod, a broken zip, an entry over the size cap).
 */
export async function readAsset(
  request: AssetRequest,
  roots: AssetRoots,
  zips: ModZips
): Promise<Buffer | null> {
  const file = resolveAssetPath(request, roots)
  if (file) {
    try {
      return await readFile(file)
    } catch {
      return null
    }
  }
  if (request.root !== 'data') return null
  if (roots.data && existsSync(join(roots.data, request.mod))) return null
  const location = roots.mods?.get(request.mod)
  if (location?.kind !== 'zip') return null
  return zips.read(location.path, request.segments.join('/'))
}

function isInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

export function handleAssetProtocol(getRoots: () => AssetRoots, zips: ModZips): void {
  protocol.handle(ASSET_SCHEME, async (request) => {
    const parsed = parseAssetUrl(request.url)
    const body = parsed ? await readAsset(parsed, getRoots(), zips) : null
    if (!parsed || !body) return new Response('Not found', { status: 404 })
    const name = parsed.segments.at(-1)!.toLowerCase()
    return new Response(new Uint8Array(body), {
      headers: {
        'content-type': name.endsWith('.jpg') ? 'image/jpeg' : 'image/png',
        'cache-control': 'max-age=31536000, immutable',
        // The page has another origin; WebGL only accepts CORS-approved images.
        'access-control-allow-origin': '*'
      }
    })
  })
}
