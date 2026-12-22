import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { strToU8, zipSync, type Zippable } from 'fflate'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseAssetUrl } from '@core/assets'

vi.mock('electron', () => ({ protocol: {} }))

const { readAsset, resolveAssetPath } = await import('./protocol')
type AssetRoots = import('./protocol').AssetRoots
const { validateInstall } = await import('./locate')
const { enabledMods, readLocale } = await import('./factorio')
const { ModZip, ModZips } = await import('./mod-zip')

let tmp: string
let zips: InstanceType<typeof ModZips>

function writeZip(path: string, files: Zippable): void {
  writeFileSync(path, zipSync(files))
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'fbe-assets-'))
  // icons root and an outside folder
  mkdirSync(join(tmp, 'cache', 'icons', 'item'), { recursive: true })
  writeFileSync(join(tmp, 'cache', 'icons', 'item', 'iron-plate.png'), 'png')
  mkdirSync(join(tmp, 'outside'), { recursive: true })
  writeFileSync(join(tmp, 'outside', 'secret.png'), 'secret')
  // a link inside the icons root pointing outside it ("junction" works on Windows without admin)
  symlinkSync(join(tmp, 'outside'), join(tmp, 'cache', 'icons', 'escape'), 'junction')

  // fake install
  const game = join(tmp, 'Factorio')
  mkdirSync(join(game, 'data', 'base', 'graphics', 'entity'), { recursive: true })
  mkdirSync(join(game, 'data', 'space-age'), { recursive: true })
  writeFileSync(join(game, 'data', 'base', 'info.json'), JSON.stringify({ version: '2.1.25' }))
  writeFileSync(join(game, 'data', 'space-age', 'info.json'), JSON.stringify({ version: '2.1.25' }))
  writeFileSync(join(game, 'data', 'base', 'graphics', 'entity', 'belt.png'), 'png')
  mkdirSync(join(game, 'data', 'base', 'locale', 'en'), { recursive: true })
  mkdirSync(join(game, 'data', 'space-age', 'locale', 'en'), { recursive: true })
  writeFileSync(
    join(game, 'data', 'base', 'locale', 'en', 'base.cfg'),
    '[entity-name]\nfoundry=Base foundry\nlab=Lab\n'
  )
  writeFileSync(
    join(game, 'data', 'space-age', 'locale', 'en', 'space-age.cfg'),
    '[entity-name]\r\nfoundry=Foundry\r\n'
  )
  const exe =
    process.platform === 'win32'
      ? join(game, 'bin', 'x64', 'factorio.exe')
      : process.platform === 'darwin'
        ? join(game, 'MacOS', 'factorio')
        : join(game, 'bin', 'x64', 'factorio')
  mkdirSync(join(exe, '..'), { recursive: true })
  writeFileSync(exe, '')

  // fake write-data with mods
  mkdirSync(join(tmp, 'write', 'mods'), { recursive: true })
  writeFileSync(
    join(tmp, 'write', 'mods', 'mod-list.json'),
    JSON.stringify({
      mods: [
        { name: 'base', enabled: true },
        { name: 'space-age', enabled: true },
        { name: 'Krastorio2', enabled: true },
        { name: 'zip-mod', enabled: true },
        { name: 'folder-mod', enabled: true },
        { name: 'dev-mod', enabled: true },
        { name: 'missing-mod', enabled: true },
        { name: 'unread-mod', enabled: true },
        { name: 'disabled-mod', enabled: false }
      ]
    })
  )
  const mods = join(tmp, 'write', 'mods')
  // broken zips (empty files)
  writeFileSync(join(mods, 'Krastorio2_2.0.9.zip'), '')
  writeFileSync(join(mods, 'Krastorio2_2.0.10.zip'), '')
  // a zip whose top-level folder does not match its file name; an older version next to it
  writeZip(join(mods, 'zip-mod_1.2.0.zip'), {
    'zip-mod-src': {
      'info.json': strToU8(JSON.stringify({ name: 'zip-mod', version: '1.2.0' })),
      graphics: { 'machine.png': strToU8('zip png'), 'huge.png': new Uint8Array(4096) },
      locale: {
        en: {
          'b.cfg': strToU8('[entity-name]\nzip-machine=Zip machine B\n'),
          'a.cfg': strToU8('[entity-name]\nfoundry=Zip foundry\nzip-machine=Zip machine A\n')
        }
      }
    }
  })
  writeZip(join(mods, 'zip-mod_1.1.0.zip'), {
    'zip-mod': { graphics: { 'machine.png': strToU8('old png') } }
  })
  // a versioned folder, with a link out of it
  writeFiles(join(mods, 'folder-mod_0.3.0'), {
    'info.json': JSON.stringify({ version: '0.3.0' }),
    'graphics/pipe.png': 'folder png',
    'locale/en/folder.cfg': '[entity-name]\nfoundry=Folder foundry\n'
  })
  symlinkSync(join(tmp, 'outside'), join(mods, 'folder-mod_0.3.0', 'escape'), 'junction')
  // an unversioned folder: version from info.json
  writeFiles(join(mods, 'dev-mod'), {
    'info.json': JSON.stringify({ version: '0.9.1' }),
    'graphics/dev.png': 'dev png'
  })
  // an unversioned folder without info.json next to a versioned zip: the zip wins
  writeFiles(join(mods, 'unread-mod'), { 'graphics/x.png': 'unversioned' })
  writeZip(join(mods, 'unread-mod_0.1.0.zip'), {
    'unread-mod': { 'info.json': strToU8('{}') }
  })
  // a locale file linking out of its mod folder
  writeFiles(join(tmp, 'outside-locale'), {
    'en/evil.cfg': '[entity-name]\nlab=Outside lab\n'
  })
  symlinkSync(join(tmp, 'outside-locale'), join(mods, 'dev-mod', 'locale'), 'junction')
  // a disabled mod
  writeZip(join(mods, 'disabled-mod_1.0.0.zip'), {
    'disabled-mod': { 'x.png': strToU8('disabled') }
  })
})

beforeAll(() => {
  zips = new ModZips()
})

afterAll(() => {
  zips.closeAll()
  rmSync(tmp, { recursive: true, force: true })
})

describe('resolveAssetPath', () => {
  const roots = (): { icons: string; data: string } => ({
    icons: join(tmp, 'cache', 'icons'),
    data: join(tmp, 'Factorio', 'data')
  })
  const resolveUrl = (url: string): string | null => {
    const request = parseAssetUrl(url)
    return request ? resolveAssetPath(request, roots()) : null
  }

  it('serves files inside the roots', () => {
    expect(resolveUrl('factorio-asset://icons/item/iron-plate.png')).toBe(
      join(tmp, 'cache', 'icons', 'item', 'iron-plate.png')
    )
    expect(resolveUrl('factorio-asset://data/base/graphics/entity/belt.png')).toBe(
      join(tmp, 'Factorio', 'data', 'base', 'graphics', 'entity', 'belt.png')
    )
  })

  it('refuses missing files and links that lead outside the root', () => {
    expect(resolveUrl('factorio-asset://icons/item/missing.png')).toBeNull()
    expect(resolveUrl('factorio-asset://icons/escape/secret.png')).toBeNull()
  })

  it('refuses everything when the root is not available', () => {
    const request = parseAssetUrl('factorio-asset://icons/item/iron-plate.png')!
    expect(resolveAssetPath(request, { icons: null, data: null })).toBeNull()
  })

  it('refuses requests crafted past the URL parser', () => {
    expect(resolveAssetPath({ root: 'icons', segments: ['..', 'outside.png'] }, roots())).toBeNull()
    expect(
      resolveAssetPath({ root: 'data', mod: '..', segments: ['outside', 'secret.png'] }, roots())
    ).toBeNull()
  })
})

describe('validateInstall', () => {
  it('accepts a folder with data/base/info.json and the executable', () => {
    expect(validateInstall(join(tmp, 'Factorio'))).toMatchObject({
      path: join(tmp, 'Factorio'),
      version: '2.1.25'
    })
  })
  it('rejects other folders', () => {
    expect(validateInstall(join(tmp, 'outside'))).toBeNull()
    expect(validateInstall(join(tmp, 'does-not-exist'))).toBeNull()
  })
})

describe('enabledMods', () => {
  it('reads versions and locations of built-in and downloaded mods', () => {
    const install = validateInstall(join(tmp, 'Factorio'))!
    const mods = join(tmp, 'write', 'mods')
    expect(enabledMods(install, join(tmp, 'write'))).toEqual([
      { name: 'base', version: '2.1.25' },
      { name: 'space-age', version: '2.1.25' },
      {
        name: 'Krastorio2',
        version: '2.0.10',
        downloaded: true,
        location: { kind: 'zip', path: join(mods, 'Krastorio2_2.0.10.zip') }
      },
      {
        name: 'zip-mod',
        version: '1.2.0',
        downloaded: true,
        location: { kind: 'zip', path: join(mods, 'zip-mod_1.2.0.zip') }
      },
      {
        name: 'folder-mod',
        version: '0.3.0',
        downloaded: true,
        location: { kind: 'folder', path: join(mods, 'folder-mod_0.3.0') }
      },
      {
        name: 'dev-mod',
        version: '0.9.1',
        downloaded: true,
        location: { kind: 'folder', path: join(mods, 'dev-mod') }
      },
      { name: 'missing-mod', version: 'unknown', downloaded: true },
      {
        name: 'unread-mod',
        version: '0.1.0',
        downloaded: true,
        location: { kind: 'zip', path: join(mods, 'unread-mod_0.1.0.zip') }
      }
    ])
  })

  it('works without a mods directory', () => {
    const install = validateInstall(join(tmp, 'Factorio'))!
    expect(enabledMods(install, join(tmp, 'no-write-data'))).toEqual([
      { name: 'base', version: '2.1.25' }
    ])
  })
})

describe('readLocale', () => {
  it('reads built-in mods first, then downloaded mods (zip and folder) in load order', async () => {
    const install = validateInstall(join(tmp, 'Factorio'))!
    const locale = await readLocale(install, enabledMods(install, join(tmp, 'write')), zips)
    expect(locale).toEqual({
      'entity-name.foundry': 'Folder foundry',
      'entity-name.lab': 'Lab',
      'entity-name.zip-machine': 'Zip machine B'
    })
  })

  it('reads only built-in mods when downloaded ones have no location', async () => {
    const install = validateInstall(join(tmp, 'Factorio'))!
    const locale = await readLocale(
      install,
      [
        { name: 'base', version: '2.1.25' },
        { name: 'space-age', version: '2.1.25' },
        { name: 'Krastorio2', version: '2.0.10', downloaded: true }
      ],
      zips
    )
    expect(locale).toEqual({ 'entity-name.foundry': 'Foundry', 'entity-name.lab': 'Lab' })
  })
})

describe('ModZip', () => {
  it('looks entries up relative to the top-level folder, by exact name', async () => {
    const zip = await ModZip.open(join(tmp, 'write', 'mods', 'zip-mod_1.2.0.zip'))
    try {
      expect((await zip.read('graphics/machine.png'))?.toString()).toBe('zip png')
      expect(await zip.read('zip-mod-src/graphics/machine.png')).toBeNull()
      expect(await zip.read('graphics/Machine.png')).toBeNull()
      expect(await zip.read('graphics/missing.png')).toBeNull()
      expect(zip.list('locale/en').sort()).toEqual(['locale/en/a.cfg', 'locale/en/b.cfg'])
    } finally {
      zip.close()
    }
  })

  it('refuses entries over the size cap', async () => {
    const zip = await ModZip.open(join(tmp, 'write', 'mods', 'zip-mod_1.2.0.zip'))
    try {
      expect(await zip.read('graphics/huge.png', 1024)).toBeNull()
      expect((await zip.read('graphics/huge.png', 4096))?.length).toBe(4096)
    } finally {
      zip.close()
    }
  })

  it('rejects a broken zip, which ModZips reads as missing', async () => {
    const broken = join(tmp, 'write', 'mods', 'Krastorio2_2.0.10.zip')
    await expect(ModZip.open(broken)).rejects.toThrow()
    expect(await zips.read(broken, 'graphics/x.png')).toBeNull()
  })
})

describe('readAsset (downloaded mods)', () => {
  const roots = (): AssetRoots => {
    const install = validateInstall(join(tmp, 'Factorio'))!
    const mods = new Map(
      enabledMods(install, join(tmp, 'write')).flatMap((m) =>
        m.location ? [[m.name, m.location] as const] : []
      )
    )
    return { icons: null, data: join(tmp, 'Factorio', 'data'), mods }
  }
  const read = async (url: string): Promise<string | null> => {
    const request = parseAssetUrl(url)
    const bytes = request ? await readAsset(request, roots(), zips) : null
    return bytes ? bytes.toString() : null
  }

  it('serves a zip, a versioned folder and an unversioned folder', async () => {
    expect(await read('factorio-asset://data/zip-mod/graphics/machine.png?v=abc')).toBe('zip png')
    expect(await read('factorio-asset://data/folder-mod/graphics/pipe.png')).toBe('folder png')
    expect(await read('factorio-asset://data/dev-mod/graphics/dev.png')).toBe('dev png')
    expect(await read('factorio-asset://data/base/graphics/entity/belt.png')).toBe('png')
  })

  it('refuses missing files, disabled and unknown mods, broken zips', async () => {
    expect(await read('factorio-asset://data/zip-mod/graphics/missing.png')).toBeNull()
    expect(await read('factorio-asset://data/disabled-mod/x.png')).toBeNull()
    expect(await read('factorio-asset://data/missing-mod/x.png')).toBeNull()
    expect(await read('factorio-asset://data/Krastorio2/graphics/x.png')).toBeNull()
  })

  it('keeps folder mods inside their folder', async () => {
    expect(await read('factorio-asset://data/folder-mod/escape/secret.png')).toBeNull()
    expect(
      await readAsset(
        { root: 'data', mod: 'folder-mod', segments: ['..', 'dev-mod', 'graphics', 'dev.png'] },
        roots(),
        zips
      )
    ).toBeNull()
  })
})
