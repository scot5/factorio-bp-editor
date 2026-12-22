import { describe, expect, it } from 'vitest'
import {
  assetVersion,
  dataUrl,
  iconUrl,
  modVersionKeys,
  parseAssetUrl,
  versionedDataUrl
} from './asset-url'

describe('asset URLs', () => {
  it('builds and parses icon URLs', () => {
    const url = iconUrl('item', 'iron-plate')
    expect(url).toBe('factorio-asset://icons/item/iron-plate.png')
    expect(parseAssetUrl(url)).toEqual({ root: 'icons', segments: ['item', 'iron-plate.png'] })
  })

  it('keys icon URLs by the game data, and parses them the same', () => {
    const db = {
      formatVersion: 20,
      gameVersion: '2.1.25',
      mods: [{ name: 'base', version: '2.1.25' }]
    }
    const key = assetVersion(db)
    expect(key).toMatch(/^[a-z0-9]{1,16}$/)
    expect(assetVersion({ ...db })).toBe(key)
    expect(assetVersion({ ...db, gameVersion: '2.1.26' })).not.toBe(key)
    expect(
      assetVersion({ ...db, mods: [...db.mods, { name: 'quality', version: '2.1.25' }] })
    ).not.toBe(key)
    const url = iconUrl('item', 'iron-plate', key)
    expect(url).toBe(`factorio-asset://icons/item/iron-plate.png?v=${key}`)
    expect(parseAssetUrl(url)).toEqual({ root: 'icons', segments: ['item', 'iron-plate.png'] })
  })

  it('builds and parses data URLs from __mod__ paths', () => {
    const url = dataUrl(
      '__base__/graphics/entity/assembling-machine-2/assembling-machine-2-base.png'
    )!
    expect(url).toBe(
      'factorio-asset://data/base/graphics/entity/assembling-machine-2/assembling-machine-2-base.png'
    )
    expect(parseAssetUrl(url)).toEqual({
      root: 'data',
      mod: 'base',
      segments: ['graphics', 'entity', 'assembling-machine-2', 'assembling-machine-2-base.png']
    })
    expect(dataUrl('__space-age__/graphics/icons/foundry.png')).toBe(
      'factorio-asset://data/space-age/graphics/icons/foundry.png'
    )
    expect(dataUrl('graphics/no-mod.png')).toBeNull()
  })

  it.each([
    'factorio-asset://icons/item/../../secret.png',
    'factorio-asset://icons/item/%2e%2e/secret.png',
    'factorio-asset://icons/item/..%2F..%2Fsecret.png',
    'factorio-asset://icons/item/..%5C..%5Csecret.png',
    'factorio-asset://icons/C:%5Cwindows%5Cx.png',
    'factorio-asset://icons/item/a%00.png',
    'factorio-asset://icons/item//x.png',
    'factorio-asset://icons/item/x.exe',
    'factorio-asset://icons/item/x.png?y=1',
    'factorio-asset://icons/item/x.png?v=1&y=2',
    'factorio-asset://icons/item/x.png?v=../a',
    'factorio-asset://icons/item/x.png?v=',
    'factorio-asset://icons/a/b/c.png',
    'factorio-asset://data/base/../../x.png',
    'factorio-asset://data/../x.png',
    'factorio-asset://data/base',
    'factorio-asset://elsewhere/x.png',
    'file:///etc/passwd',
    'https://example.com/x.png',
    'not a url'
  ])('rejects %s', (url) => {
    expect(parseAssetUrl(url)).toBeNull()
  })
})

describe('versioned data URLs of downloaded mods', () => {
  const mods = [
    { name: 'base', version: '2.1.25' },
    { name: 'zip-mod', version: '1.2.0', downloaded: true as const }
  ]
  const keys = modVersionKeys(mods)

  it('keys only downloaded mods, by version', () => {
    expect([...keys.keys()]).toEqual(['zip-mod'])
    const key = keys.get('zip-mod')!
    expect(key).toMatch(/^[a-z0-9]{1,16}$/)
    const updated = modVersionKeys([{ name: 'zip-mod', version: '1.3.0', downloaded: true }])
    expect(updated.get('zip-mod')).not.toBe(key)
  })

  it('adds ?v= to downloaded mods only, and parses back to the same request', () => {
    const builtin = dataUrl('__base__/graphics/entity/belt.png')!
    expect(versionedDataUrl(builtin, keys)).toBe(builtin)
    const url = versionedDataUrl(dataUrl('__zip-mod__/graphics/machine.png')!, keys)
    expect(url).toBe(`factorio-asset://data/zip-mod/graphics/machine.png?v=${keys.get('zip-mod')}`)
    expect(versionedDataUrl(url, keys)).toBe(url)
    expect(parseAssetUrl(url)).toEqual({
      root: 'data',
      mod: 'zip-mod',
      segments: ['graphics', 'machine.png']
    })
    expect(versionedDataUrl(iconUrl('item', 'zip-mod'), keys)).toBe(iconUrl('item', 'zip-mod'))
  })
})
