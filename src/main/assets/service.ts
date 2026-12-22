import { createHash } from 'crypto'
import { existsSync, readdirSync } from 'fs'
import { cp, mkdir, readFile, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import type { AssetStatus } from '@core/ipc'
import {
  buildPrototypeDb,
  DB_FORMAT_VERSION,
  type IconCategory,
  type PrototypeDb
} from '@core/prototypes'
import {
  enabledMods,
  GameRunningError,
  readLocale,
  runFactorio,
  writeDataDir,
  type EnabledMod,
  type ModInfo,
  type ModLocation
} from './factorio'
import { ModZips } from './mod-zip'
import { findInstall, validateInstall, type FactorioInstall } from './locate'
import type { AssetRoots } from './protocol'
import type { SettingsStore } from '../settings'

/**
 * Game data for the app: the install, the prototype database and icons.
 * See docs/spec/03-game-assets.md.
 *
 * Cache: `<userData>/prototype-cache/<game version>-<mods hash>-f<format>/`
 *   prototype-db.json
 *   icons/<category>/<name>.png   (copied from `--dump-icon-sprites`)
 *
 * The game is only started when the user asks (`load`), never automatically.
 */

/** Cache key input when downloaded mods are enabled (see `cacheKey`). */
const DOWNLOADED_MODS_MARKER = '|downloaded-mods-1'

const ICON_CATEGORIES: IconCategory[] = [
  'item',
  'entity',
  'recipe',
  'fluid',
  'virtual-signal',
  'tile',
  'quality',
  'technology',
  'space-location',
  'item-group',
  'equipment',
  'asteroid-chunk'
]

export class AssetService {
  private status: AssetStatus = { state: 'detecting' }
  private install: FactorioInstall | null = null
  private cacheDir: string | null = null
  private db: PrototypeDb | null = null
  /** Enabled downloaded mods by name, where found (from the last `detect`). */
  private modLocations = new Map<string, ModLocation>()
  /** Open mod zips; closed whenever game data is detected or loaded again. */
  readonly zips = new ModZips()
  private listeners = new Set<(status: AssetStatus) => void>()

  constructor(
    private readonly cacheRoot: string,
    private readonly settings: SettingsStore
  ) {}

  getStatus(): AssetStatus {
    return this.status
  }

  onStatus(listener: (status: AssetStatus) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  roots(): AssetRoots {
    return {
      icons: this.status.state === 'ready' && this.cacheDir ? join(this.cacheDir, 'icons') : null,
      data: this.install ? join(this.install.path, 'data') : null,
      mods: this.modLocations
    }
  }

  async getDb(): Promise<PrototypeDb | null> {
    if (this.db) return this.db
    if (this.status.state !== 'ready' || !this.cacheDir) return null
    this.db = JSON.parse(
      await readFile(join(this.cacheDir, 'prototype-db.json'), 'utf8')
    ) as PrototypeDb
    return this.db
  }

  /** Finds the install and checks for a usable cache. Never starts the game. */
  async detect(): Promise<AssetStatus> {
    this.setStatus({ state: 'detecting' })
    this.db = null
    this.zips.closeAll()
    this.modLocations = new Map()
    this.install = await findInstall(this.settings.get().gamePath)
    if (!this.install) return this.setStatus({ state: 'no-install' })
    const { key, mods } = this.cacheKey(this.install)
    this.cacheDir = join(this.cacheRoot, key)
    this.modLocations = locations(mods)
    const base = { install: this.installStatus(this.install), mods: modInfos(mods) }
    if (existsSync(join(this.cacheDir, 'prototype-db.json')))
      return this.setStatus({ state: 'ready', ...base })
    return this.setStatus({ state: 'not-loaded', ...base })
  }

  /** Uses a folder the user picked. Returns false if it is not a Factorio install. */
  async setGamePath(path: string): Promise<boolean> {
    if (!validateInstall(path)) return false
    this.settings.update({ gamePath: path })
    await this.detect()
    return true
  }

  /** Forgets the folder the user picked, so detection decides again. */
  async clearGamePath(): Promise<AssetStatus> {
    if (this.settings.get().gamePath !== undefined) this.settings.update({ gamePath: undefined })
    return this.detect()
  }

  /** The install as the status reports it; `chosen` when it is the folder the user picked. */
  private installStatus(install: FactorioInstall): NonNullable<AssetStatus['install']> {
    const { path, version } = install
    return this.settings.get().gamePath === path
      ? { path, version, chosen: true }
      : { path, version }
  }

  /** Runs the game's data and icon dumps and builds the cache. */
  async load(): Promise<AssetStatus> {
    if (!this.install || !this.cacheDir) await this.detect()
    const install = this.install
    if (!install) return this.status
    // The mods may have changed since `detect`: store the DB under their key.
    const { key, mods } = this.cacheKey(install)
    const cacheDir = join(this.cacheRoot, key)
    this.cacheDir = cacheDir
    this.zips.closeAll()
    this.modLocations = locations(mods)
    const base = { install: this.installStatus(install), mods: modInfos(mods) }
    const scriptOutput = join(writeDataDir(install), 'script-output')

    try {
      this.setStatus({ state: 'loading', ...base, message: 'Reading prototypes from Factorio…' })
      await runFactorio(install, ['--dump-data'])
      this.setStatus({ state: 'loading', ...base, message: 'Rendering icons with Factorio…' })
      await runFactorio(install, ['--dump-icon-sprites'])

      this.setStatus({ state: 'loading', ...base, message: 'Building the prototype database…' })
      const raw = JSON.parse(await readFile(join(scriptOutput, 'data-raw-dump.json'), 'utf8'))
      const db = buildPrototypeDb(raw, {
        gameVersion: install.version,
        mods: modInfos(mods),
        locale: await readLocale(install, mods, this.zips)
      })

      await rm(cacheDir, { recursive: true, force: true })
      await mkdir(join(cacheDir, 'icons'), { recursive: true })
      for (const category of ICON_CATEGORIES) {
        const from = join(scriptOutput, category)
        if (!existsSync(from)) continue
        await cp(from, join(cacheDir, 'icons', category), { recursive: true })
        db.icons[category] = readdirSync(from)
          .filter((f) => f.endsWith('.png'))
          .map((f) => f.slice(0, -4))
          .sort()
      }
      await writeFile(join(cacheDir, 'prototype-db.json'), JSON.stringify(db))
      this.db = db
      return this.setStatus({ state: 'ready', ...base })
    } catch (error) {
      return this.setStatus({
        state: 'error',
        ...base,
        message:
          error instanceof GameRunningError
            ? error.message
            : String(error instanceof Error ? error.message : error),
        gameRunning: error instanceof GameRunningError
      })
    }
  }

  private cacheKey(install: FactorioInstall): { key: string; mods: EnabledMod[] } {
    const mods = enabledMods(install, writeDataDir(install))
    // Names and versions only, so where a mod lives does not change the key.
    // With downloaded mods, a marker too: caches from before their sprites and
    // locale were read lack their names, so they are built again once.
    const named = mods.map(({ name, version }) => ({ name, version }))
    const marker = mods.some((m) => m.downloaded) ? DOWNLOADED_MODS_MARKER : ''
    const hash = createHash('sha1')
      .update(JSON.stringify(named) + marker)
      .digest('hex')
      .slice(0, 10)
    return { key: `${install.version}-${hash}-f${DB_FORMAT_VERSION}`, mods }
  }

  private setStatus(status: AssetStatus): AssetStatus {
    this.status = status
    for (const listener of this.listeners) listener(status)
    return status
  }
}

/** Mods as the status and the prototype DB report them (no local paths). */
function modInfos(mods: readonly EnabledMod[]): ModInfo[] {
  return mods.map(({ name, version, downloaded }) =>
    downloaded ? { name, version, downloaded } : { name, version }
  )
}

function locations(mods: readonly EnabledMod[]): Map<string, ModLocation> {
  const map = new Map<string, ModLocation>()
  for (const mod of mods) if (mod.location) map.set(mod.name, mod.location)
  return map
}
