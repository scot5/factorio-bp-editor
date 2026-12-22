import * as yauzl from 'yauzl'

/**
 * Read access to downloaded mods packed as zips. See docs/spec/03-game-assets.md
 * § Asset protocol.
 *
 * A mod zip has one top-level folder (any name); paths are relative to it.
 * Entries are read by random access, so a large zip is never loaded whole.
 * Zip contents are untrusted: entries are looked up by exact name only, and
 * an entry is read only up to `MAX_ENTRY_BYTES` uncompressed.
 */

/** Largest uncompressed entry served (the biggest game sprite sheets are far below this). */
export const MAX_ENTRY_BYTES = 64 * 1024 * 1024

export class ModZip {
  private constructor(
    private readonly zip: yauzl.ZipFile,
    private readonly entries: ReadonlyMap<string, yauzl.Entry>
  ) {}

  static async open(path: string): Promise<ModZip> {
    const zip = await yauzl.openPromise(path, { lazyEntries: true, autoClose: false })
    try {
      const all = await readEntries(zip)
      return new ModZip(zip, indexEntries(all))
    } catch (error) {
      zip.close()
      throw error
    }
  }

  /** Relative paths of the files under a folder (`locale/en`), not recursive. */
  list(folder: string): string[] {
    const prefix = `${folder}/`
    return [...this.entries.keys()].filter(
      (name) => name.startsWith(prefix) && !name.slice(prefix.length).includes('/')
    )
  }

  /** An entry's bytes, or null when it is missing or larger than `maxBytes`. */
  async read(path: string, maxBytes = MAX_ENTRY_BYTES): Promise<Buffer | null> {
    const entry = this.entries.get(path)
    if (!entry || entry.uncompressedSize > maxBytes) return null
    const stream = await this.zip.openReadStreamPromise(entry)
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      size += chunk.length
      // yauzl also checks the real size against the declared one
      if (size > maxBytes) {
        stream.destroy()
        return null
      }
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }

  close(): void {
    this.zip.close()
  }
}

function readEntries(zip: yauzl.ZipFile): Promise<yauzl.Entry[]> {
  return new Promise((resolve, reject) => {
    const entries: yauzl.Entry[] = []
    zip.on('entry', (entry: yauzl.Entry) => {
      entries.push(entry)
      zip.readEntry()
    })
    zip.on('end', () => resolve(entries))
    zip.on('error', reject)
    zip.readEntry()
  })
}

/**
 * Files by path relative to the top-level folder. The top-level folder is the
 * one holding `info.json`, else the first entry's; entries outside it and
 * folder entries are left out.
 */
function indexEntries(entries: readonly yauzl.Entry[]): Map<string, yauzl.Entry> {
  const info = entries.find((e) => /^[^/]+\/info\.json$/.test(e.fileName))
  const top = (info ?? entries[0])?.fileName.split('/')[0]
  const index = new Map<string, yauzl.Entry>()
  if (!top) return index
  const prefix = `${top}/`
  for (const entry of entries) {
    if (!entry.fileName.startsWith(prefix) || entry.fileName.endsWith('/')) continue
    index.set(entry.fileName.slice(prefix.length), entry)
  }
  return index
}

/**
 * Open mod zips by path, opened on first use and kept until `closeAll` (game
 * data reloads). A zip that fails to open stays failed until then.
 */
export class ModZips {
  private readonly open = new Map<string, Promise<ModZip | null>>()

  get(path: string): Promise<ModZip | null> {
    let zip = this.open.get(path)
    if (!zip) {
      zip = ModZip.open(path).catch(() => null)
      this.open.set(path, zip)
    }
    return zip
  }

  /** An entry's bytes, or null (missing entry, broken zip, too large). */
  async read(path: string, entry: string, maxBytes = MAX_ENTRY_BYTES): Promise<Buffer | null> {
    const zip = await this.get(path)
    if (!zip) return null
    try {
      return await zip.read(entry, maxBytes)
    } catch {
      return null
    }
  }

  closeAll(): void {
    const zips = [...this.open.values()]
    this.open.clear()
    for (const zip of zips) void zip.then((z) => z?.close())
  }
}
