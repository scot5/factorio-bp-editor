/**
 * App updates (docs/spec/01-architecture.md § Packaging and updates). Pure
 * rules; `src/main/updater.ts` drives electron-updater with them.
 */

/** Where releases are published (GitHub Releases of the public repository). */
export const RELEASES_URL = 'https://github.com/scot5/factorio-bp-editor/releases'

/**
 * How an install updates. `auto`: electron-updater downloads the update and
 * installs it on restart (Windows NSIS, Linux AppImage). `notify`: the app
 * only says a new version exists and links to its release page (macOS, where
 * Squirrel.Mac needs a signed app, and Linux packages such as .deb).
 */
export type UpdateMode = 'auto' | 'notify'

export function updateMode(platform: string, appImage: boolean): UpdateMode {
  if (platform === 'win32') return 'auto'
  if (platform === 'linux' && appImage) return 'auto'
  return 'notify'
}

/** The release page of a version ("0.2.0" → …/releases/tag/v0.2.0). */
export function releaseUrl(version: string): string {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)
    ? `${RELEASES_URL}/tag/v${version}`
    : RELEASES_URL
}

export type UpdateStatus =
  /** Updates are off: a development run, or tests. */
  | { state: 'disabled' }
  | { state: 'idle' }
  | { state: 'checking' }
  /** A newer version exists (notify mode, or auto mode while it downloads). */
  | { state: 'available'; version: string; mode: UpdateMode; percent?: number }
  /** Downloaded; installs when the app restarts (auto mode). */
  | { state: 'ready'; version: string }
  | { state: 'error'; message: string }
