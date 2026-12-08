import { diffBlueprints } from '@core/analysis'
import { decode, DecodeError, type BlueprintEnvelope } from '@core/codec'
import {
  emptyHistory,
  execute,
  isDirty,
  NO_LINKS,
  syncInstances,
  type DocumentLinks,
  type History,
  type SyncInstancesArgs
} from '@core/edit'
import type { LibraryEntry } from '@core/library'
import { getNode, pathKey, pathOfKey, type Blueprint, type BookPath } from '@core/model'
import { staleInstances, usersInOrder, type Instance, type SyncSource } from '@core/subbp'
import { useAssets } from './assets'
import { useDocuments, type OpenDocument } from './documents'
import { saveClosedEntry, saveDocument, useLibrary } from './library'
import { asSource, freshSource, type Loaded } from './subbp-sources'

/**
 * Propagation on save (docs/spec/11-sub-blueprints.md § Propagation on save):
 * after a blueprint or variant entry is saved, the entries that use it,
 * directly or through others, are updated and saved in order, so each sees
 * the new content of the ones before it.
 *
 * When the dialog opens, the whole chain is worked out in memory without
 * saving (`checkPropagation`), for the counts and Show changes. **Update and
 * save** then does it for real (`runPropagation`), reading each source from
 * the library, where the rows before it have just been saved.
 */

/** One entry to update, in update order. */
export interface PropagateRow {
  id: string
  title: string
  /** The rows before it that it uses: when one is not saved, it is skipped. */
  after: string[]
}

/** What changes in a row's blueprints, from the blueprint diff (06 § 7). */
export interface ChangeCounts {
  added: number
  changed: number
  removed: number
  wires: number
  tiles: number
}

/** A row as worked out when the dialog opens. */
export type RowCheck =
  | {
      kind: 'ready'
      /** Instances to update. */
      count: number
      changes: ChangeCounts
      warnings: string[]
      /** Open in a tab with unsaved changes: updated there, not saved. */
      unsaved: boolean
    }
  | { kind: 'current' }
  | { kind: 'blocked'; message: string }
  | { kind: 'error'; message: string }

/** What Update and save did with a row. */
export type RowOutcome =
  | { kind: 'saved'; count: number; warnings: string[] }
  | { kind: 'unsaved'; count: number; warnings: string[] }
  | { kind: 'current' }
  | { kind: 'unticked' }
  | { kind: 'skipped'; message: string }
  | { kind: 'failed'; message: string }

type Fail = { ok: false; message: string }
const fail = (message: string): Fail => ({ ok: false, message })

/** The entries to update after saving `savedId`, in update order. Empty: no dialog. */
export function propagationRows(savedId: string): PropagateRow[] {
  return usersInOrder(useLibrary.getState().index, savedId).map(({ entry, after }) => ({
    id: entry.id,
    title: entry.title,
    after
  }))
}

// ---------------------------------------------------------------------------
// Reading an entry

/** An entry's document state: from its open tab, or read from the library. */
interface EntryState {
  envelope: BlueprintEnvelope
  links: DocumentLinks
  history: History
  /** The tab it is open in. */
  doc?: OpenDocument
}

async function entryState(row: PropagateRow): Promise<({ ok: true } & EntryState) | Fail> {
  const doc = useDocuments.getState().documents.find((d) => d.libraryId === row.id && !d.base)
  if (doc) return { ok: true, envelope: doc.envelope, links: doc.links, history: doc.history, doc }
  const read = await window.api.library.read(row.id)
  if (!read.ok) return read
  const { string, history, links, linksBroken } = read.value
  if (linksBroken) return fail(linksBroken)
  try {
    return {
      ok: true,
      envelope: decode(string),
      links: links && Object.keys(links).length ? { instances: links } : NO_LINKS,
      history: history ?? emptyHistory()
    }
  } catch (error) {
    return fail(error instanceof DecodeError ? error.userMessage : String(error))
  }
}

// ---------------------------------------------------------------------------
// Working out the update of one entry

/** The entries saved (or, in the check, worked out) so far: their instances are to update. */
class Changed {
  private readonly ids: Set<string>

  constructor(saved: string) {
    this.ids = new Set([saved])
  }

  add(id: string): void {
    this.ids.add(id)
  }

  /** Whether instances of `source` come from changed content: it, or a variant's base. */
  touches(source: string): boolean {
    if (this.ids.has(source)) return true
    const base = useLibrary.getState().index.entries.find((e) => e.id === source)?.base
    return base !== undefined && this.ids.has(base)
  }
}

type LoadSource = (entry: LibraryEntry) => Promise<Loaded>

/** One `syncInstances` per blueprint of the entry that has out-of-date instances. */
interface Plan {
  jobs: SyncInstancesArgs[]
  count: number
}

/** The instances of `list` from changed sources, with those sources, or why not. */
async function changedSources(
  list: readonly Instance[],
  changed: Changed,
  load: LoadSource
): Promise<{ ok: true; sources: Record<string, SyncSource> } | Fail> {
  const index = useLibrary.getState().index
  const sources: Record<string, SyncSource> = {}
  for (const id of new Set(list.map((i) => i.source))) {
    const entry = index.entries.find((e) => e.id === id)
    if (!entry || !changed.touches(id)) continue
    const loaded = await load(entry)
    if (!loaded.ok) return fail(`${entry.title}: ${loaded.message}`)
    sources[id] = loaded.value
  }
  return { ok: true, sources }
}

/** The updates of an entry's out-of-date instances that come from changed sources. */
async function planUpdate(
  state: EntryState,
  changed: Changed,
  load: LoadSource
): Promise<({ ok: true } & Plan) | Fail> {
  const { lookup, db } = useAssets.getState()
  const jobs: SyncInstancesArgs[] = []
  let count = 0
  for (const [key, list] of Object.entries(state.links.instances ?? {})) {
    const path = pathOfKey(key)
    if (!path) continue
    const read = await changedSources(list, changed, load)
    if (!read.ok) return read
    const hashes = new Map(Object.entries(read.sources).map(([id, s]) => [id, s.materialised.hash]))
    const stale = staleInstances(list, hashes)
    if (!stale.size) continue
    count += stale.size
    const updates = list.filter((i) => stale.has(i.id)).map((i) => ({ id: i.id, source: i.source }))
    jobs.push({ path, updates, sources: read.sources, lookup, db })
  }
  return { ok: true, jobs, count }
}

/** Runs the updates on an entry's state outside any tab: each one undo step in its history. */
function applyPlan(
  state: EntryState,
  jobs: readonly SyncInstancesArgs[]
): ({ ok: true; warnings: string[] } & EntryState) | Fail {
  let { envelope, links, history } = state
  const warnings: string[] = []
  for (const job of jobs) {
    const result = execute(envelope, history, syncInstances, job, { links, activePath: job.path })
    if (!result.ok) return result
    envelope = result.envelope
    links = result.links
    history = result.history
    warnings.push(...result.warnings)
  }
  return { ok: true, envelope, links, history, warnings }
}

const blueprintAt = (envelope: BlueprintEnvelope, path: BookPath): Blueprint | undefined => {
  const node = getNode(envelope, path)
  return node?.kind === 'blueprint' ? (node.payload as Blueprint) : undefined
}

/** What the updates change in each blueprint they touch, added up. */
function changeCounts(
  before: BlueprintEnvelope,
  after: BlueprintEnvelope,
  paths: readonly BookPath[]
): ChangeCounts {
  const { lookup } = useAssets.getState()
  const counts: ChangeCounts = { added: 0, changed: 0, removed: 0, wires: 0, tiles: 0 }
  for (const path of new Map(paths.map((p) => [pathKey(p), p])).values()) {
    const was = blueprintAt(before, path)
    const now = blueprintAt(after, path)
    if (!was || !now) continue
    const diff = diffBlueprints(was, now, lookup)
    counts.added += diff.added.length
    counts.changed += diff.changed.length
    counts.removed += diff.removed.length
    counts.wires += diff.wires.added.length + diff.wires.removed.length
    counts.tiles += diff.tiles.added + diff.tiles.removed + diff.tiles.changed
  }
  return counts
}

// ---------------------------------------------------------------------------
// Skipping the users of a row that is not saved

/** Why a row's users are skipped: the first row in the chain that was not saved. */
interface Blocker {
  title: string
  unsaved: boolean
}

function blockMessage(blocker: Blocker, title: string): string {
  return blocker.unsaved
    ? `${blocker.title} has unsaved changes. Save it to update ${title}.`
    : `${blocker.title} could not be updated, so ${title} is skipped.`
}

/** The rows whose users are skipped, and why. */
class Blocked {
  private readonly rows = new Map<string, Blocker>()

  block(row: PropagateRow, blocker: Blocker): void {
    this.rows.set(row.id, blocker)
  }

  /** Why `row` is skipped, or undefined; a skipped row skips its users in turn. */
  check(row: PropagateRow): string | undefined {
    const blocker = row.after.map((id) => this.rows.get(id)).find((b) => b !== undefined)
    if (!blocker) return undefined
    this.rows.set(row.id, blocker)
    return blockMessage(blocker, row.title)
  }
}

// ---------------------------------------------------------------------------
// The check, when the dialog opens

/**
 * Sources for the check: an entry worked out by an earlier row (or a variant
 * of one) is materialised from that content; the others are read as usual.
 * Each is loaded once.
 */
function checkLoader(worked: ReadonlyMap<string, BlueprintEnvelope>): LoadSource {
  const cache = new Map<string, Promise<Loaded>>()
  const loadNow = async (entry: LibraryEntry): Promise<Loaded> => {
    const own = worked.get(entry.id)
    if (own) return asSource(entry, own)
    const base = entry.base === undefined ? undefined : worked.get(entry.base)
    if (!base) return freshSource(entry)
    const read = await window.api.library.readVariant(entry.id)
    return read.ok ? asSource(entry, base, read.value.variant) : read
  }
  return (entry) => {
    let loaded = cache.get(entry.id)
    if (!loaded) {
      loaded = loadNow(entry)
      cache.set(entry.id, loaded)
    }
    return loaded
  }
}

async function checkRow(
  row: PropagateRow,
  changed: Changed,
  worked: Map<string, BlueprintEnvelope>
): Promise<RowCheck> {
  const state = await entryState(row)
  if (!state.ok) return { kind: 'error', message: state.message }
  const plan = await planUpdate(state, changed, checkLoader(worked))
  if (!plan.ok) return { kind: 'error', message: plan.message }
  if (!plan.jobs.length) return { kind: 'current' }
  const after = applyPlan(state, plan.jobs)
  if (!after.ok) return { kind: 'error', message: after.message }
  worked.set(row.id, after.envelope)
  changed.add(row.id)
  const paths = plan.jobs.map((j) => j.path)
  return {
    kind: 'ready',
    count: plan.count,
    changes: changeCounts(state.envelope, after.envelope, paths),
    warnings: after.warnings,
    unsaved: state.doc !== undefined && isDirty(state.doc.history)
  }
}

/**
 * Works out every row in memory, in order, and reports each as it is done.
 * Nothing is saved and no document changes.
 */
export async function checkPropagation(
  savedId: string,
  rows: readonly PropagateRow[],
  report: (id: string, check: RowCheck) => void
): Promise<void> {
  const changed = new Changed(savedId)
  const worked = new Map<string, BlueprintEnvelope>()
  const blocked = new Blocked()
  await inOrder(rows, async (row) => {
    const why = blocked.check(row)
    if (why) {
      report(row.id, { kind: 'blocked', message: why })
      return
    }
    const check = await checkRow(row, changed, worked)
    if (check.kind === 'error' || (check.kind === 'ready' && check.unsaved))
      blocked.block(row, { title: row.title, unsaved: check.kind === 'ready' })
    report(row.id, check)
  })
}

/**
 * Runs `step` on each row in turn, each once the one before has finished:
 * a row must see the rows before it, so they never run at the same time.
 */
function inOrder<T>(items: readonly T[], step: (item: T) => Promise<void>): Promise<void> {
  return items.reduce<Promise<void>>((done, item) => done.then(() => step(item)), Promise.resolve())
}

// ---------------------------------------------------------------------------
// Update and save

/** Updates an entry open in a tab: saved too when the tab was clean. */
async function updateOpen(doc: OpenDocument, plan: Plan): Promise<RowOutcome> {
  const unsaved = isDirty(doc.history)
  const warnings: string[] = []
  for (const job of plan.jobs) {
    const result = useDocuments.getState().runCommandIn(doc.id, syncInstances, job)
    if (!result.ok) return { kind: 'failed', message: result.message }
    warnings.push(...result.warnings)
  }
  if (unsaved) return { kind: 'unsaved', count: plan.count, warnings }
  const saved = await saveDocument(doc.id)
  return saved.ok
    ? { kind: 'saved', count: plan.count, warnings }
    : { kind: 'failed', message: saved.message }
}

/** Updates an entry that is not open, and saves it with its history. */
async function updateClosed(id: string, state: EntryState, plan: Plan): Promise<RowOutcome> {
  const after = applyPlan(state, plan.jobs)
  if (!after.ok) return { kind: 'failed', message: after.message }
  const saved = await saveClosedEntry(id, after)
  return saved.ok
    ? { kind: 'saved', count: plan.count, warnings: after.warnings }
    : { kind: 'failed', message: saved.message }
}

async function updateRow(row: PropagateRow, changed: Changed): Promise<RowOutcome> {
  const state = await entryState(row)
  if (!state.ok) return { kind: 'failed', message: state.message }
  const plan = await planUpdate(state, changed, freshSource)
  if (!plan.ok) return { kind: 'failed', message: plan.message }
  if (!plan.jobs.length) return { kind: 'current' }
  return state.doc ? updateOpen(state.doc, plan) : updateClosed(row.id, state, plan)
}

/**
 * Update and save: goes down the rows in order. A row is updated from the
 * library as it is now, so it sees the rows saved before it. A row that fails
 * or is left unsaved skips the rows that use it; the others go on. An
 * unticked row is left as it is, and its users still take their other updates.
 */
export async function runPropagation(
  savedId: string,
  rows: readonly PropagateRow[],
  ticked: ReadonlySet<string>,
  report: (id: string, outcome: RowOutcome) => void
): Promise<void> {
  const changed = new Changed(savedId)
  const blocked = new Blocked()
  await inOrder(rows, async (row) => {
    if (!ticked.has(row.id)) {
      report(row.id, { kind: 'unticked' })
      return
    }
    const why = blocked.check(row)
    if (why) {
      report(row.id, { kind: 'skipped', message: why })
      return
    }
    let outcome: RowOutcome
    try {
      outcome = await updateRow(row, changed)
    } catch (error) {
      outcome = { kind: 'failed', message: error instanceof Error ? error.message : String(error) }
    }
    if (outcome.kind === 'saved') changed.add(row.id)
    if (outcome.kind === 'failed' || outcome.kind === 'unsaved')
      blocked.block(row, { title: row.title, unsaved: outcome.kind === 'unsaved' })
    report(row.id, outcome)
  })
}
