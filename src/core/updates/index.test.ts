import { describe, expect, it } from 'vitest'
import { RELEASES_URL, releaseUrl, updateMode } from '.'

describe('updates', () => {
  it('auto-updates where electron-updater can install without signing', () => {
    expect(updateMode('win32', false)).toBe('auto')
    expect(updateMode('linux', true)).toBe('auto')
    expect(updateMode('linux', false)).toBe('notify')
    expect(updateMode('darwin', false)).toBe('notify')
  })

  it('links a version to its release page, and anything odd to the list', () => {
    expect(releaseUrl('0.2.0')).toBe(`${RELEASES_URL}/tag/v0.2.0`)
    expect(releaseUrl('1.0.0-beta.1')).toBe(`${RELEASES_URL}/tag/v1.0.0-beta.1`)
    expect(releaseUrl('../../evil')).toBe(RELEASES_URL)
  })
})
