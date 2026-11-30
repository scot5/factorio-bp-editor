import type {
  BreakCondition,
  Breakpoint,
  HitMode,
  SignalAt,
  SignalId,
  SimComparator,
  TrainEventKind,
  Watch
} from '@core/sim'

/**
 * The breakpoint editor's form (docs/spec/09-circuit-debugger.md
 * § Breakpoints): one condition on one place of one entity, and back. Groups
 * (all / any) are not made by the form.
 */

/** Where the condition reads: an entity side, or the network on one of its connectors. */
export type Place =
  'output' | 'input' | 'input-red' | 'input-green' | 'net-1' | 'net-2' | 'net-3' | 'net-4'

export type DraftKind = 'compare' | 'changed' | 'crosses' | 'state' | 'train'

export interface Draft {
  entity: number
  place: Place
  kind: DraftKind
  signalMode: 'signal' | 'anything' | 'everything'
  signal: SignalId | undefined
  op: SimComparator
  /** Number fields as typed. */
  value: string
  direction: 'up' | 'down' | 'either'
  threshold: string
  state: string
  stateTo: 'any' | 'true' | 'false'
  /** train: the event, and the train id and station it is limited to (empty: any). */
  trainEvent: TrainEventKind
  train: string
  station: string
  hitMode: HitMode
  hitN: string
  log: string
  label: string
}

export function newDraft(entity: number, signal: SignalId | undefined, state = 'enabled'): Draft {
  return {
    entity,
    place: 'output',
    kind: 'compare',
    signalMode: 'signal',
    signal,
    op: '>',
    value: '0',
    direction: 'up',
    threshold: '0',
    state,
    stateTo: 'any',
    trainEvent: 'arrives',
    train: '',
    station: '',
    hitMode: 'every',
    hitN: '1',
    log: '',
    label: ''
  }
}

const INT32_MIN = -2147483648
const INT32_MAX = 2147483647

/** An int32 from a typed field, or undefined. */
function int(text: string): number | undefined {
  if (!/^\s*-?\d+\s*$/.test(text)) return undefined
  const n = Number(text)
  return n >= INT32_MIN && n <= INT32_MAX ? n : undefined
}

function placeOf(d: Draft): SignalAt['at'] {
  const entity = { entity: d.entity }
  if (d.place.startsWith('net-'))
    return { network: { entity, connector: Number(d.place.slice(4)) } }
  if (d.place === 'output') return { entity, side: 'output', wires: 'both' }
  if (d.place === 'input') return { entity, side: 'input', wires: 'both' }
  return { entity, side: 'input', wires: d.place === 'input-red' ? 'red' : 'green' }
}

function signalAt(d: Draft): SignalAt | undefined {
  const signal = d.signalMode === 'signal' ? d.signal : d.signalMode
  return signal ? { signal, at: placeOf(d) } : undefined
}

function trainOf(d: Draft): BreakCondition | string {
  const train = d.train.trim() ? int(d.train) : undefined
  if (d.train.trim() && (train === undefined || train < 1))
    return 'The train id must be a whole number, 1 or more.'
  return {
    kind: 'train',
    event: d.trainEvent,
    ...(train === undefined ? {} : { train }),
    ...(d.station ? { station: d.station } : {})
  }
}

function conditionOf(d: Draft): BreakCondition | string {
  if (d.kind === 'train') return trainOf(d)
  if (d.kind === 'state') {
    const state = d.state as Extract<BreakCondition, { kind: 'state' }>['state']
    return {
      kind: 'state',
      entity: { entity: d.entity },
      state,
      ...(d.stateTo === 'any' ? {} : { to: d.stateTo === 'true' })
    }
  }
  const at = signalAt(d)
  if (!at) return 'Pick a signal.'
  if (d.kind === 'changed') return { kind: 'changed', value: at }
  if (d.kind === 'crosses') {
    if (typeof at.signal === 'string') return 'Crossing needs a specific signal.'
    const threshold = int(d.threshold)
    if (threshold === undefined) return 'The threshold must be a whole number.'
    return { kind: 'crosses', value: at, direction: d.direction, threshold }
  }
  const right = int(d.value)
  if (right === undefined) return 'The value must be a whole number.'
  return { kind: 'compare', left: at, op: d.op, right }
}

/** The breakpoint a draft describes, or why it cannot be made. */
export function draftToBreakpoint(
  d: Draft,
  id: string,
  enabled = true
): { ok: true; breakpoint: Breakpoint } | { ok: false; message: string } {
  const when = conditionOf(d)
  if (typeof when === 'string') return { ok: false, message: when }
  let hit: Breakpoint['hit']
  if (d.hitMode !== 'every') {
    const n = int(d.hitN)
    if (n === undefined || n < 1) return { ok: false, message: 'The hit count must be 1 or more.' }
    hit = { mode: d.hitMode, n }
  }
  const log = d.log.trim()
  const label = d.label.trim()
  return {
    ok: true,
    breakpoint: {
      id,
      enabled,
      when,
      ...(label ? { label } : {}),
      ...(hit ? { hit } : {}),
      ...(log ? { log } : {})
    }
  }
}

function placeFrom(at: SignalAt['at']): { entity: number; place: Place } | undefined {
  if ('network' in at) {
    if (!('entity' in at.network.entity)) return undefined
    return { entity: at.network.entity.entity, place: `net-${at.network.connector}` as Place }
  }
  if (!('entity' in at.entity)) return undefined
  if (at.side === 'output') return { entity: at.entity.entity, place: 'output' }
  const place: Place = at.wires === 'both' ? 'input' : `input-${at.wires}`
  return { entity: at.entity.entity, place }
}

function signalFields(at: SignalAt): Pick<Draft, 'signalMode' | 'signal'> {
  return typeof at.signal === 'string'
    ? { signalMode: at.signal, signal: undefined }
    : { signalMode: 'signal', signal: at.signal }
}

function stateDraft(c: Extract<BreakCondition, { kind: 'state' }>, base: Draft): Draft {
  return {
    ...base,
    kind: 'state',
    state: c.state,
    stateTo: (c.to === undefined ? 'any' : String(c.to)) as Draft['stateTo']
  }
}

function trainDraft(c: Extract<BreakCondition, { kind: 'train' }>, base: Draft): Draft {
  return {
    ...base,
    kind: 'train',
    trainEvent: c.event,
    train: c.train === undefined ? '' : String(c.train),
    station: c.station ?? ''
  }
}

/** The form for an existing breakpoint, or undefined when the form cannot show it (groups, slots, signal operands). */
export function breakpointToDraft(bp: Breakpoint): Draft | undefined {
  const c = bp.when
  const base = (entity: number): Draft => ({
    ...newDraft(entity, undefined),
    hitMode: bp.hit?.mode ?? 'every',
    hitN: String(bp.hit?.n ?? 1),
    log: bp.log ?? '',
    label: bp.label ?? ''
  })
  if (c.kind === 'train') return trainDraft(c, base(0))
  if (c.kind === 'state')
    return 'entity' in c.entity ? stateDraft(c, base(c.entity.entity)) : undefined
  if (c.kind === 'compare') {
    if (typeof c.right !== 'number') return undefined
    const p = placeFrom(c.left.at)
    if (!p) return undefined
    return {
      ...base(p.entity),
      ...p,
      ...signalFields(c.left),
      kind: 'compare',
      op: c.op,
      value: String(c.right)
    }
  }
  if (c.kind === 'changed' || c.kind === 'crosses') {
    const p = placeFrom(c.value.at)
    if (!p) return undefined
    const d: Draft = { ...base(p.entity), ...p, ...signalFields(c.value), kind: c.kind }
    return c.kind === 'crosses'
      ? { ...d, direction: c.direction, threshold: String(c.threshold) }
      : d
  }
  return undefined
}

/** The watch a draft describes (its place, signal and label), or why it cannot be made. */
export function draftToWatch(
  d: Draft,
  id: string,
  color: number
): { ok: true; watch: Watch } | { ok: false; message: string } {
  const target = signalAt(d)
  if (!target) return { ok: false, message: 'Pick a signal.' }
  const label = d.label.trim()
  return { ok: true, watch: { id, target, color, ...(label ? { label } : {}) } }
}

/** The form for an existing watch, or undefined for a slot reference. */
export function watchToDraft(w: Watch): Draft | undefined {
  const p = placeFrom(w.target.at)
  if (!p) return undefined
  return { ...newDraft(p.entity, undefined), ...p, ...signalFields(w.target), label: w.label ?? '' }
}
