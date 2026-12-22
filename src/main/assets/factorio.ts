import { execFile } from 'child_process'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'fs'
import { dirname, isAbsolute, join, relative } from 'path'
import { parseEnabledMods, resolveWriteDataDir } from '@core/assets'
import { parseLocaleCfg, type Locale } from '@core/prototypes'
import { systemWriteDataDir, type FactorioInstall } from './locate'
import type { ModZips } from './mod-zip'

/** Folder where Factorio writes mods, saves and `script-output` for this install. */
export function writeDataDir(install: FactorioInstall): string {
  const cfgPath = join(install.path, 'config-path.cfg')
  return resolveWriteDataDir(
    existsSync(cfgPath) ? readFileSync(cfgPath, 'utf8') : null,
    {
      installDir: install.path,
      executableDir: dirname(install.executable),
      systemWriteData: systemWriteDataDir(),
      systemReadData: join(install.path, 'data')
    },
    (configDir) => {
      const ini = join(configDir, 'config.ini')
      return existsSync(ini) ? readFileSync(ini, 'utf8') : null
    }
  )
}

export interface ModInfo {
  name: string
  version: string
  /** A mod from the mods directory, not one of the install's `data/<mod>` folders. */
  downloaded?: true
}

/** Where a downloaded mod lives: a `.zip` or a folder in `<write-data>/mods`. */
export interface ModLocation {
  kind: 'zip' | 'folder'
  path: string
}

export interface EnabledMod extends ModInfo {
  /** Downloaded mods found in the mods directory. */
  location?: ModLocation
}

/**
 * Enabled mods, their versions and, for downloaded mods, where they live.
 * Built-in mods (base, space-age, …) take their version from
 * `data/<mod>/info.json`. Downloaded mods are `<name>_<version>.zip`,
 * `<name>_<version>` folders or a `<name>` folder (version from its
 * `info.json`) in the mods directory; the highest version wins, a folder
 * before a zip of the same version. A mod that is not found gets version
 * `unknown` and no location.
 */
export function enabledMods(install: FactorioInstall, writeData: string): EnabledMod[] {
  const modsDir = join(writeData, 'mods')
  const modList = join(modsDir, 'mod-list.json')
  const names = existsSync(modList) ? parseEnabledMods(readFileSync(modList, 'utf8')) : ['base']
  const modFiles = existsSync(modsDir) ? readdirSync(modsDir) : []
  return names.map((name) => {
    const builtin = readInfoVersion(join(install.path, 'data', name))
    if (builtin !== null) return { name, version: builtin }
    const candidates = modCandidates(name, modsDir, modFiles)
    const best = candidates.toSorted(compareCandidates).at(-1)
    return best
      ? { name, version: best.version, downloaded: true, location: best.location }
      : { name, version: 'unknown', downloaded: true }
  })
}

interface Candidate {
  version: string
  location: ModLocation
}

function modCandidates(name: string, modsDir: string, modFiles: readonly string[]): Candidate[] {
  const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
  const versioned = new RegExp(String.raw`^${escaped}_(\d+\.\d+\.\d+)(\.zip)?$`)
  const candidates: Candidate[] = []
  for (const file of modFiles) {
    const path = join(modsDir, file)
    const match = versioned.exec(file)
    if (match) {
      const kind = match[2] ? 'zip' : 'folder'
      if (kind === 'folder' && !isDirectory(path)) continue
      candidates.push({ version: match[1]!, location: { kind, path } })
    } else if (file === name && isDirectory(path)) {
      candidates.push({
        version: readInfoVersion(path) ?? 'unknown',
        location: { kind: 'folder', path }
      })
    }
  }
  return candidates
}

function compareCandidates(a: Candidate, b: Candidate): number {
  // `unknown` (an unversioned folder without a readable info.json) ranks lowest
  const unknown = Number(b.version === 'unknown') - Number(a.version === 'unknown')
  if (unknown !== 0) return unknown
  const byVersion = a.version.localeCompare(b.version, undefined, { numeric: true })
  if (byVersion !== 0) return byVersion
  // a folder before a zip of the same version
  return Number(a.location.kind === 'folder') - Number(b.location.kind === 'folder')
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** `version` from `<folder>/info.json`, or null when it is missing or unreadable. */
function readInfoVersion(folder: string): string | null {
  const file = join(folder, 'info.json')
  if (!existsSync(file)) return null
  try {
    const { version } = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }
    return typeof version === 'string' ? version : null
  } catch {
    return null
  }
}

/** Locale files are read in name order. */
function byName(a: string, b: string): number {
  return a.localeCompare(b)
}

/** Largest locale file read. */
const MAX_LOCALE_BYTES = 4 * 1024 * 1024

/**
 * English locale: `data/core`, then the built-in mods in load order (from
 * `data/<mod>/locale/en/*.cfg`), then the downloaded mods in load order (from
 * `locale/en/*.cfg` in their zip or folder). Later files win. A broken zip, an
 * unreadable folder or file, and a file whose real path leaves its mod's
 * folder (a link) are skipped.
 */
export async function readLocale(
  install: FactorioInstall,
  mods: readonly EnabledMod[],
  zips: ModZips
): Promise<Locale> {
  const locale: Locale = {}
  /** Reads `<root>/locale/en/*.cfg`, keeping to files whose real path is inside `root`. */
  const readFolder = (root: string): void => {
    let realRoot: string
    let files: string[]
    try {
      realRoot = realpathSync(root)
      files = readdirSync(join(root, 'locale', 'en'))
    } catch {
      return // no locale folder, or not readable
    }
    for (const name of files.filter((f) => f.endsWith('.cfg')).sort(byName)) {
      try {
        const file = realpathSync(join(root, 'locale', 'en', name))
        const rel = relative(realRoot, file)
        if (rel.startsWith('..') || isAbsolute(rel)) continue
        if (statSync(file).size > MAX_LOCALE_BYTES) continue
        parseLocaleCfg(readFileSync(file, 'utf8'), locale)
      } catch {
        // unreadable file: skip it
      }
    }
  }
  for (const name of ['core', ...mods.filter((m) => !m.downloaded).map((m) => m.name)])
    readFolder(join(install.path, 'data', name))
  for (const mod of mods) {
    const location = mod.location
    if (!location) continue
    if (location.kind === 'folder') {
      readFolder(location.path)
      continue
    }
    const zip = await zips.get(location.path)
    if (!zip) continue
    for (const file of zip
      .list('locale/en')
      .filter((f) => f.endsWith('.cfg'))
      .sort(byName)) {
      const bytes = await zips.read(location.path, file, MAX_LOCALE_BYTES)
      if (bytes) parseLocaleCfg(bytes.toString('utf8'), locale)
    }
  }
  return locale
}

/** The game is running: Factorio holds an exclusive lock on its write-data folder. */
export class GameRunningError extends Error {
  constructor() {
    super('Factorio is running. Close the game and try again.')
    this.name = 'GameRunningError'
  }
}

/**
 * Runs the game binary with dump flags (`--dump-data`, `--dump-icon-sprites`).
 * Results go to `<write-data>/script-output`.
 *
 * `SteamAppId` keeps a Steam build from restarting itself through Steam (which
 * would detach from us, ignore the result and keep the lock); it only affects
 * this child process.
 */
export function runFactorio(
  install: FactorioInstall,
  args: string[],
  timeoutMs = 5 * 60_000
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      install.executable,
      args,
      {
        cwd: dirname(install.executable),
        env: { ...process.env, SteamAppId: '427520', SteamGameId: '427520' },
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024
      },
      (error, stdout, stderr) => {
        const output = `${stdout}\n${stderr}`
        if (/Couldn't create lock file|Is another instance already running/i.test(output)) {
          reject(new GameRunningError())
        } else if (error) {
          const last = output.trim().split(/\r?\n/).slice(-5).join('\n')
          reject(new Error(`Factorio ${args.join(' ')} failed: ${error.message}\n${last}`))
        } else {
          resolve(output)
        }
      }
    )
  })
}
