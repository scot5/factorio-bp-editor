import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  MAX_SHARED_SCENARIOS,
  MAX_SIM_FILE_BYTES,
  ScenarioSchema,
  emptySharedIndex,
  isSharedId,
  sanitizeSharedIndex,
  type Scenario,
  type SharedEntry,
  type SharedIndex
} from '@core/sim'
import { LibraryError } from './store'

/**
 * The shared scenario library on disk (docs/spec/09-circuit-debugger.md §
 * Scenario library): `scenarios/index.json` plus `scenarios/<id>.json`, one
 * shared scenario (with slots) each. Changes are written atomically, one at
 * a time, as in the blueprint library.
 */
export class ScenarioStore {
  private index: Promise<SharedIndex> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly dir: string) {}

  async list(): Promise<SharedIndex> {
    return structuredClone(await this.load())
  }

  /** A shared scenario; a missing or broken file is an error for the user. */
  async read(id: string): Promise<Scenario> {
    const entry = (await this.load()).entries.find((e) => e.id === id)
    if (!entry) throw new LibraryError('That shared scenario no longer exists.')
    try {
      const text = await readFile(this.file(id), 'utf8')
      if (text.length > MAX_SIM_FILE_BYTES) throw new Error('too large')
      return ScenarioSchema.parse(JSON.parse(text))
    } catch {
      throw new LibraryError(`The file of "${entry.title}" could not be read.`)
    }
  }

  /** Saves a scenario (with its slots) as a new shared one. */
  create(value: unknown): Promise<SharedEntry> {
    const parsed = ScenarioSchema.safeParse(value)
    if (!parsed.success) return Promise.reject(new LibraryError('The scenario could not be saved.'))
    const scenario = parsed.data
    const text = JSON.stringify(scenario)
    if (text.length > MAX_SIM_FILE_BYTES)
      return Promise.reject(new LibraryError('The scenario is too large to save.'))
    return this.change(async (index) => {
      if (index.entries.length >= MAX_SHARED_SCENARIOS)
        throw new LibraryError('The scenario library is full.')
      const now = new Date().toISOString()
      const entry: SharedEntry = {
        id: randomUUID(),
        title: scenario.name,
        ...(scenario.description ? { description: scenario.description.slice(0, 2000) } : {}),
        slots: (scenario.slots ?? []).map((s) => s.label),
        createdAt: now,
        updatedAt: now
      }
      await this.write(this.file(entry.id), text)
      index.entries.push(entry)
      return entry
    })
  }

  /**
   * Removes a shared scenario: the index first, so a failed write leaves the
   * entry and its file as they were, then the file, now unlisted (a file left
   * behind is harmless).
   */
  async remove(id: string): Promise<void> {
    const file = this.file(id)
    await this.change((index) => {
      if (!index.entries.some((e) => e.id === id))
        throw new LibraryError('That shared scenario no longer exists.')
      index.entries = index.entries.filter((e) => e.id !== id)
    })
    await rm(file, { force: true }).catch(() => undefined)
  }

  /** The index; callers share one read. A failed read is not kept, so the next call tries again. */
  private load(): Promise<SharedIndex> {
    if (this.index !== null) return this.index
    const read: Promise<SharedIndex> = this.readIndex().catch((error: unknown) => {
      if (this.index === read) this.index = null
      throw error
    })
    this.index = read
    return read
  }

  /** The index on disk: a missing or unparsable one is an empty library, other failures are errors. */
  private async readIndex(): Promise<SharedIndex> {
    let text: string
    try {
      text = await readFile(join(this.dir, 'scenarios', 'index.json'), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return emptySharedIndex()
      throw new LibraryError('The scenario library could not be read.')
    }
    try {
      return sanitizeSharedIndex(JSON.parse(text))
    } catch {
      return emptySharedIndex()
    }
  }

  /**
   * Runs a change on a copy of the index, then writes it; changes run one at
   * a time. File system failures become a LibraryError for the user.
   */
  private change<T>(run: (index: SharedIndex) => T | Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      const index = structuredClone(await this.load())
      try {
        const result = await run(index)
        await this.write(join(this.dir, 'scenarios', 'index.json'), JSON.stringify(index))
        this.index = Promise.resolve(index)
        return result
      } catch (error) {
        if (error instanceof LibraryError) throw error
        throw new LibraryError('The scenario library could not be saved.')
      }
    })
    this.queue = next.catch(() => undefined)
    return next
  }

  private async write(file: string, text: string): Promise<void> {
    await mkdir(join(this.dir, 'scenarios'), { recursive: true })
    const temp = `${file}.${randomUUID()}.tmp`
    await writeFile(temp, text, 'utf8')
    await rename(temp, file)
  }

  private file(id: string): string {
    if (!isSharedId(id)) throw new LibraryError('Not a scenario id.')
    return join(this.dir, 'scenarios', `${id}.json`)
  }
}
