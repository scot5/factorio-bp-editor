import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  MAX_SCRATCH_FILE_BYTES,
  OUTSIDE_SCRATCH,
  ScratchDirs,
  insideScratch,
  readScratchFile,
  writeScratchFile
} from './scratch'

let root: string
let scratch: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fbe-scratch-'))
  scratch = join(root, 'session')
  mkdirSync(scratch)
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('insideScratch', () => {
  it('accepts paths inside the directory, existing or not', () => {
    expect(insideScratch(scratch, join(scratch, 'a.txt'))).toBe(join(scratch, 'a.txt'))
    expect(insideScratch(scratch, join(scratch, 'x', 'y', 'z.txt'))).toBe(
      join(scratch, 'x', 'y', 'z.txt')
    )
    expect(insideScratch(scratch, scratch)).toBe(scratch)
  })

  it('rejects relative paths, traversal and siblings', () => {
    expect(() => insideScratch(scratch, 'a.txt')).toThrow(OUTSIDE_SCRATCH)
    expect(() => insideScratch(scratch, join(scratch, '..', 'a.txt'))).toThrow(OUTSIDE_SCRATCH)
    expect(() => insideScratch(scratch, `${scratch}-other`)).toThrow(OUTSIDE_SCRATCH)
    expect(() => insideScratch(scratch, join(root, 'a.txt'))).toThrow(OUTSIDE_SCRATCH)
  })

  it('rejects a link inside that points outside', () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    try {
      symlinkSync(outside, join(scratch, 'link'), 'junction')
    } catch {
      return // links not permitted on this machine
    }
    expect(() => insideScratch(scratch, join(scratch, 'link', 'a.txt'))).toThrow(OUTSIDE_SCRATCH)
  })
})

describe('scratch files', () => {
  it('writes with parent directories and reads back', async () => {
    const file = join(scratch, 'notes', 'a.txt')
    await writeScratchFile(scratch, file, 'one\ntwo\nthree\nfour')
    await expect(readScratchFile(scratch, file)).resolves.toBe('one\ntwo\nthree\nfour')
  })

  it('reads a line range (1-based line, limit in lines)', async () => {
    const file = join(scratch, 'a.txt')
    writeFileSync(file, 'one\ntwo\nthree\nfour')
    await expect(readScratchFile(scratch, file, 2, 2)).resolves.toBe('two\nthree')
    await expect(readScratchFile(scratch, file, 3)).resolves.toBe('three\nfour')
    await expect(readScratchFile(scratch, file, null, 1)).resolves.toBe('one')
  })

  it('refuses files outside and oversized writes', async () => {
    await expect(readScratchFile(scratch, join(root, 'x.txt'))).rejects.toThrow(OUTSIDE_SCRATCH)
    await expect(writeScratchFile(scratch, join(root, 'x.txt'), 'x')).rejects.toThrow(
      OUTSIDE_SCRATCH
    )
    await expect(
      writeScratchFile(scratch, join(scratch, 'big.txt'), 'x'.repeat(MAX_SCRATCH_FILE_BYTES + 1))
    ).rejects.toThrow(/too large/)
    expect(existsSync(join(root, 'x.txt'))).toBe(false)
  })
})

describe('ScratchDirs', () => {
  it('creates distinct directories and clears them all', async () => {
    const dirs = new ScratchDirs(join(root, 'all'))
    const a = await dirs.create()
    const b = await dirs.create()
    expect(a).not.toBe(b)
    writeFileSync(join(a, 'f.txt'), 'x')
    await dirs.clear()
    expect(existsSync(a)).toBe(false)
    expect(existsSync(b)).toBe(false)
  })

  it('removes one directory, and nothing outside its root', async () => {
    const dirs = new ScratchDirs(join(root, 'all'))
    const a = await dirs.create()
    const b = await dirs.create()
    await dirs.remove(a)
    expect(existsSync(a)).toBe(false)
    expect(existsSync(b)).toBe(true)
    await dirs.remove(join(root, 'all'))
    await dirs.remove(scratch)
    expect(existsSync(b)).toBe(true)
    expect(existsSync(scratch)).toBe(true)
  })
})
