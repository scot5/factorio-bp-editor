import { CnfBuilder, FALSE, type Cnf } from './cnf'
import { edgeColours, edgesFrom, edgesTo, validateNetwork, type SplitterNetwork } from './network'

/**
 * Encodes laying out a splitter network on a grid as CNF
 * (docs/spec/06-analysis.md § 9 Balancer generation, SAT layout). Written
 * from the belt rules of 06 § 8, not ported. Colour classes, edge splitters
 * and the two pruning rules are ideas from Factorio-SAT (GPL-3.0, as is this
 * app), written anew here.
 *
 * The grid is `width` tiles across and `length` tiles along the flow, items
 * flowing north (y = 0 is the top row). The inputs enter the bottom row from
 * below and the outputs leave the top row, each as a run of adjacent columns.
 *
 * - Each tile has one role: empty, a belt, an underground entrance or exit
 *   (each facing one of four ways), or the left or right half of a splitter.
 *   Splitters face north only.
 * - A flow is one belt of items from a tile into a neighbour. It carries one
 *   colour: that of the network edge it belongs to.
 * - A belt sends a flow ahead and takes exactly one flow, from behind or
 *   from one side (a turn); two flows in would be a side-load, which a
 *   network has no place for. A splitter half sends north whenever the tile
 *   ahead is not empty. Every flow sent must be taken by the tile it enters.
 * - An underground channel runs beneath the tiles from an entrance to the
 *   first exit ahead facing the same way, within `maxDistance`. No other
 *   underground on that axis may sit over a channel, so the pairing the game
 *   makes cannot differ from the encoded one.
 * - Layouts with a simpler twin are left out, so no shortest layout is lost:
 *   an underground over empty tiles only (straight belts would do), and a
 *   splitter fed by two straight belts (it could sit one row back).
 * - Colours are the network's edge colours (`SplitterNetwork.colours`).
 *   Splitters with the same colours in and out are one type, placed as often
 *   as the network has them; a splitter takes its type's colours in and
 *   sends its type's colours out, on either half.
 */

export interface LayoutSize {
  /** Tiles across the flow. */
  width: number
  /** Tiles along the flow. */
  length: number
  /** Most tiles from an underground entrance to its exit (the tier's max_distance). */
  maxDistance: number
  /**
   * Edge splitters, as Factorio-SAT's `--edge-splitters`: a splitter fed only
   * by inputs sits in the row behind them, and one feeding only outputs on
   * both halves in the top row. Prunes the search a lot; it can miss a shorter layout in theory.
   */
  edgeSplitters?: boolean
}

export interface Encoding {
  cnf: Cnf
  /** Reads a model (model[v] for variable v) back as grid rows in the template format. */
  decode(model: readonly boolean[]): string[]
}

/** N, E, S, W as unit steps; index d is direction d × 4. */
const STEP = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 }
] as const
const ARROW = ['^', '>', 'v', '<'] as const
const N = 0
const E = 1
const S = 2
const W = 3
const opposite = (d: number): number => (d + 2) % 4

/** Tile roles: 0 empty, 1–4 belt, 5–8 entrance, 9–12 exit (by direction), 13–14 splitter halves. */
const EMPTY = 0
const belt = (d: number): number => 1 + d
const entrance = (d: number): number => 5 + d
const exit = (d: number): number => 9 + d
const LEFT = 13
const RIGHT = 14
const ROLES = 15

export function encodeLayout(network: SplitterNetwork, size: LayoutSize): Encoding {
  validateNetwork(network)
  return new Encoder(network, size).encode()
}

class Encoder {
  private readonly cnf = new CnfBuilder()
  private readonly w: number
  private readonly h: number
  private readonly colours: number
  /** role[tile][r] */
  private readonly role: number[][] = []
  /** flowOut[tile][d]: a flow leaves the tile towards d. */
  private readonly flowOut: number[][] = []
  /** colour[flow var] → the colour literals of that flow. */
  private readonly colourOf = new Map<number, number[]>()
  /** channel[tile][d][c]: an underground channel heading d reaches the tile, carrying c. */
  private readonly channel: number[][][] = []
  /** channelAny[tile][d]: some channel heading d reaches the tile. */
  private readonly channelAny: number[][] = []
  private readonly inPort: number[] = []
  private readonly outPort: number[] = []
  /** Each edge's colour, numbered from 0. */
  private readonly edgeColour: number[]
  /** Splitters with the same colours in and out, and how many the network has. */
  private readonly types: SplitterType[]
  /** place[type][tile]: a splitter of the type has its left half on the tile. */
  private readonly place: number[][] = []

  constructor(
    private readonly network: SplitterNetwork,
    private readonly size: LayoutSize
  ) {
    this.w = size.width
    this.h = size.length
    const ids = new Map<number, number>()
    this.edgeColour = edgeColours(network).map((c) => {
      if (!ids.has(c)) ids.set(c, ids.size)
      return ids.get(c)!
    })
    this.colours = ids.size
    this.types = splitterTypes(network, this.edgeColour)
  }

  private tile(x: number, y: number): number {
    return x >= 0 && x < this.w && y >= 0 && y < this.h ? y * this.w + x : -1
  }

  private neighbour(t: number, d: number): number {
    const x = t % this.w
    const y = Math.floor(t / this.w)
    return this.tile(x + STEP[d]!.x, y + STEP[d]!.y)
  }

  /** The flow into tile t from its side d. */
  private flowIn(t: number, d: number): number {
    const from = this.neighbour(t, d)
    if (from >= 0) return this.flowOut[from]![opposite(d)]!
    const x = t % this.w
    return d === S ? this.inPort[x]! : FALSE
  }

  private colour(flow: number, c: number): number {
    return flow === FALSE ? FALSE : this.colourOf.get(flow)![c]!
  }

  encode(): Encoding {
    this.makeVars()
    this.ports()
    for (let t = 0; t < this.w * this.h; t++) {
      this.cnf.exactlyOne(this.role[t]!)
      this.emitRules(t)
      this.acceptRules(t)
      this.beltColours(t)
      this.undergrounds(t)
    }
    this.splitters()
    this.gluedSplitters()
    return { cnf: this.cnf.build(), decode: (model) => this.decode(model) }
  }

  private newFlow(): number {
    const v = this.cnf.newVar()
    const cs = Array.from({ length: this.colours }, () => this.cnf.newVar())
    this.colourOf.set(v, cs)
    this.cnf.orEquals(v, cs)
    this.cnf.atMostOne(cs)
    return v
  }

  private makeVars(): void {
    const { cnf } = this
    for (let x = 0; x < this.w; x++) {
      this.inPort.push(this.newFlow())
      this.outPort.push(this.newFlow())
    }
    for (let t = 0; t < this.w * this.h; t++) {
      const roles = Array.from({ length: ROLES }, () => cnf.newVar())
      this.role.push(roles)
      // Search empty tiles first, then plain belts: fewer stray undergrounds.
      cnf.prefer.push(roles[EMPTY]!, ...roles.slice(entrance(0)).map((v) => -v))
      const y = Math.floor(t / this.w)
      this.flowOut.push(
        [N, E, S, W].map((d) => {
          if (this.neighbour(t, d) >= 0) return this.newFlow()
          return d === N && y === 0 ? this.outPort[t % this.w]! : FALSE
        })
      )
      const channels = [N, E, S, W].map(() =>
        Array.from({ length: this.colours }, () => cnf.newVar())
      )
      this.channel.push(channels)
      this.channelAny.push(
        channels.map((ch) => {
          const v = cnf.newVar()
          cnf.orEquals(v, ch)
          cnf.atMostOne(ch)
          return v
        })
      )
    }
    this.place.push(
      ...this.types.map(() =>
        Array.from({ length: this.w * this.h }, (_, t) =>
          t % this.w < this.w - 1 ? cnf.newVar() : FALSE
        )
      )
    )
  }

  /** Input and output ports: a run of adjacent columns each, carrying their edges' colours. */
  private ports(): void {
    const { network, edgeColour } = this
    const inColours = Array.from(
      { length: network.inputs },
      (_, i) => edgeColour[edgesFrom(network, { input: i })[0]!]!
    )
    const outColours = Array.from(
      { length: network.outputs },
      (_, o) => edgeColour[edgesTo(network, { output: o })[0]!]!
    )
    this.portRun(this.inPort, inColours)
    this.portRun(this.outPort, outColours)
    // An input enters a belt or entrance facing north, as check_balancer finds
    // inputs: a splitter fed from outside counts as one input there, not two.
    for (let x = 0; x < this.w; x++) {
      const r = this.role[this.tile(x, this.h - 1)]!
      this.cnf.implies(this.inPort[x]!, r[belt(N)]!, r[entrance(N)]!)
    }
  }

  /** The ports carry each colour as often as `colours` lists it. */
  private portRun(ports: readonly number[], colours: readonly number[]): void {
    const { cnf } = this
    const count = colours.length
    const starts = Array.from({ length: this.w - count + 1 }, () => cnf.newVar())
    if (starts.length === 0) {
      cnf.add()
      return
    }
    cnf.exactlyOne(starts)
    const times = countOf(colours)
    ports.forEach((port, x) => {
      const covering = starts.filter((_, s) => s <= x && x < s + count)
      cnf.orEquals(port, covering)
      for (let c = 0; c < this.colours; c++) {
        if (!times.has(c)) cnf.add(-this.colour(port, c))
        // One colour on every port: say so directly, the counter only implies it.
        else if (times.size === 1) cnf.implies(port, this.colour(port, c))
      }
    })
    for (const [c, k] of times)
      cnf.exactly(
        ports.map((p) => this.colour(p, c)),
        k
      )
  }

  /** Which ways a tile sends flows. */
  private emitRules(t: number): void {
    const { cnf } = this
    const r = this.role[t]!
    const out = this.flowOut[t]!
    for (let d = 0; d < 4; d++) {
      for (let a = 0; a < 4; a++) {
        const lit = a === d ? out[a]! : -out[a]!
        cnf.implies(r[belt(d)]!, lit)
        cnf.implies(r[exit(d)]!, lit)
      }
      cnf.implies(r[entrance(d)]!, -out[d]!)
      cnf.implies(r[EMPTY]!, -out[d]!)
    }
    const ahead = this.neighbour(t, N)
    for (const half of [LEFT, RIGHT]) {
      for (const d of [E, S, W]) cnf.implies(r[half]!, -out[d]!)
      if (ahead < 0) {
        // In the top row a half must be an output, or check_balancer counts it as one anyway.
        cnf.implies(r[half]!, out[N]!)
      } else {
        const aheadEmpty = this.role[ahead]![EMPTY]!
        cnf.add(-r[half]!, aheadEmpty, out[N]!)
        cnf.add(-r[half]!, -aheadEmpty, -out[N]!)
      }
    }
  }

  /** Which flows a tile takes. */
  private acceptRules(t: number): void {
    const { cnf } = this
    const r = this.role[t]!
    const inFrom = [N, E, S, W].map((d) => this.flowIn(t, d))
    for (let d = 0; d < 4; d++) {
      // A belt facing d: never from ahead, exactly one of behind, left and right.
      const b = r[belt(d)]!
      cnf.implies(b, -inFrom[d]!)
      const others = [opposite(d), (d + 1) % 4, (d + 3) % 4].map((a) => inFrom[a]!)
      cnf.implies(b, ...others)
      for (let i = 0; i < 3; i++) {
        for (let j = i + 1; j < 3; j++) cnf.add(-b, -others[i]!, -others[j]!)
      }
      // An entrance facing d: from behind only.
      for (let a = 0; a < 4; a++) {
        cnf.implies(r[entrance(d)]!, a === opposite(d) ? inFrom[a]! : -inFrom[a]!)
        cnf.implies(r[exit(d)]!, -inFrom[a]!)
        cnf.implies(r[EMPTY]!, -inFrom[a]!)
      }
    }
    for (const half of [LEFT, RIGHT]) {
      for (const d of [N, E, W]) cnf.implies(r[half]!, -inFrom[d]!)
    }
  }

  /** A belt sends on the colour it takes. */
  private beltColours(t: number): void {
    const r = this.role[t]!
    for (let d = 0; d < 4; d++) {
      const out = this.flowOut[t]![d]!
      for (let a = 0; a < 4; a++) {
        if (a === d) continue
        const inFlow = this.flowIn(t, a)
        if (inFlow === FALSE) continue
        for (let c = 0; c < this.colours; c++) {
          this.cnf.add(-r[belt(d)]!, -this.colour(inFlow, c), this.colour(out, c))
        }
      }
    }
  }

  private undergrounds(t: number): void {
    const { cnf } = this
    const r = this.role[t]!
    const any = this.channelAny[t]!
    for (let d = 0; d < 4; d++) {
      const ch = this.channel[t]![d]!
      const ahead = this.neighbour(t, d)
      const behind = this.neighbour(t, opposite(d))
      // Over a channel: no other underground on its axis, and no channel the other way.
      cnf.add(-any[d]!, -r[entrance(d)]!)
      cnf.add(-any[d]!, -r[entrance(opposite(d))]!)
      cnf.add(-any[d]!, -r[exit(opposite(d))]!)
      if (d < 2) cnf.add(-any[d]!, -any[opposite(d)]!)
      // An exit ends a channel and sends its colour on.
      cnf.implies(r[exit(d)]!, any[d]!)
      for (let c = 0; c < this.colours; c++) {
        cnf.add(-r[exit(d)]!, -ch[c]!, this.colour(this.flowOut[t]![d]!, c))
        // A channel not ending here goes on to the tile ahead.
        cnf.add(-ch[c]!, r[exit(d)]!, ahead < 0 ? FALSE : this.channel[ahead]![d]![c]!)
      }
      // A channel starts at an entrance behind, or comes from behind past no exit.
      if (behind < 0) {
        cnf.add(-any[d]!)
      } else {
        const rb = this.role[behind]!
        cnf.add(-any[d]!, rb[entrance(d)]!, this.channelAny[behind]![d]!)
        cnf.add(-any[d]!, rb[entrance(d)]!, -rb[exit(d)]!)
      }
      this.entranceRules(t, d)
    }
  }

  /** An entrance facing d starts a channel with the colour it takes, ending within reach. */
  private entranceRules(t: number, d: number): void {
    const { cnf } = this
    const r = this.role[t]!
    const ahead = this.neighbour(t, d)
    if (ahead < 0) {
      cnf.add(-r[entrance(d)]!)
      return
    }
    const inFlow = this.flowIn(t, opposite(d))
    for (let c = 0; c < this.colours; c++) {
      cnf.add(-r[entrance(d)]!, -this.colour(inFlow, c), this.channel[ahead]![d]![c]!)
    }
    const exits: number[] = []
    /** Not every tile between the entrance and `at` is empty. */
    const between: number[] = []
    for (let k = 1, at = ahead; k <= this.size.maxDistance && at >= 0; k++) {
      const ex = this.role[at]![exit(d)]!
      exits.push(ex)
      // Straight belts would do the same over empty tiles.
      cnf.add(-r[entrance(d)]!, -ex, ...between)
      between.push(-this.role[at]![EMPTY]!)
      at = this.neighbour(at, d)
    }
    cnf.implies(r[entrance(d)]!, ...exits)
  }

  private splitters(): void {
    const { cnf } = this
    for (let t = 0; t < this.w * this.h; t++) {
      const r = this.role[t]!
      const right = this.neighbour(t, E)
      const left = this.neighbour(t, W)
      const here = this.place.map((p) => p[t]!)
      cnf.atMostOne(here)
      if (right < 0) cnf.add(-r[LEFT]!)
      else cnf.implies(r[LEFT]!, this.role[right]![RIGHT]!)
      if (left < 0) cnf.add(-r[RIGHT]!)
      else cnf.implies(r[RIGHT]!, this.role[left]![LEFT]!)
      cnf.implies(r[LEFT]!, ...here)
      for (const p of here) cnf.implies(p, r[LEFT]!)
    }
    const rows = this.splitterRows()
    this.types.forEach((type, k) => {
      cnf.exactly(this.place[k]!, type.count)
      for (let t = 0; t < this.w * this.h; t++) {
        const p = this.place[k]![t]!
        if (p === FALSE) continue
        const row = rows[k]
        if (row !== undefined && Math.floor(t / this.w) !== row) {
          cnf.add(-p)
          continue
        }
        const right = this.neighbour(t, E)
        this.halfColours(p, [this.flowIn(t, S), this.flowIn(right, S)], type.ins)
        this.halfColours(p, [this.flowOut[t]![N]!, this.flowOut[right]![N]!], type.outs)
      }
    })
  }

  /**
   * A splitter fed by straight belts on both halves, sending on both, could
   * sit one row back with straight belts after it: leave it out. Not in the
   * rows behind the input belts, where it cannot move back, nor with
   * edgeSplitters in the top row, where those rules hold splitters.
   */
  private gluedSplitters(): void {
    const top = this.size.edgeSplitters ? 1 : 0
    for (let y = top; y <= this.h - 3; y++) {
      for (let x = 0; x < this.w - 1; x++) {
        const t = this.tile(x, y)
        const halves = [t, t + 1]
        const straight = halves.flatMap((h) => {
          const below = this.neighbour(h, S)
          return [-this.role[below]![belt(N)]!, -this.flowIn(below, S)]
        })
        const sends = halves.map((h) => -this.flowOut[h]![N]!)
        this.cnf.add(-this.role[t]![LEFT]!, ...straight, ...sends)
      }
    }
  }

  /** With edgeSplitters: the row each splitter type must sit in, if any. */
  private splitterRows(): (number | undefined)[] {
    if (!this.size.edgeSplitters) return this.types.map(() => undefined)
    const { network, edgeColour } = this
    const inputColours = new Set(edgeColour.filter((_, e) => 'input' in network.edges[e]!.from))
    const outputColours = new Set(edgeColour.filter((_, e) => 'output' in network.edges[e]!.to))
    // Only when no splitter also sends an input colour or takes an output colour.
    const sent = new Set(this.types.flatMap((t) => t.outs))
    const taken = new Set(this.types.flatMap((t) => t.ins))
    const inputsOnly = [...inputColours].every((c) => !sent.has(c))
    const outputsOnly = [...outputColours].every((c) => !taken.has(c))
    return this.types.map((type) => {
      const fedByInputs = inputsOnly && type.ins.every((c) => inputColours.has(c))
      const feedsOutputs = outputsOnly && type.outs.every((c) => outputColours.has(c))
      if (fedByInputs === feedsOutputs) return undefined
      if (fedByInputs) return this.h - 2
      // A splitter with one output cannot sit in the top row, where both halves are outputs.
      return type.outs.length === 2 ? 0 : undefined
    })
  }

  /** With splitter place p: the two flows carry exactly the colours listed, one each. */
  private halfColours(p: number, flows: readonly number[], colours: readonly number[]): void {
    const { cnf } = this
    const [a, b] = flows as [number, number]
    const times = countOf(colours)
    for (let c = 0; c < this.colours; c++) {
      const k = times.get(c) ?? 0
      if (k === 2) {
        cnf.add(-p, this.colour(a, c))
        cnf.add(-p, this.colour(b, c))
      } else if (k === 1) {
        cnf.add(-p, this.colour(a, c), this.colour(b, c))
        cnf.add(-p, -this.colour(a, c), -this.colour(b, c))
      } else {
        cnf.add(-p, -this.colour(a, c))
        cnf.add(-p, -this.colour(b, c))
      }
    }
    if (colours.length === 1) {
      // The other half stays empty.
      cnf.add(-p, -a, -b)
    }
  }

  private decode(model: readonly boolean[]): string[] {
    const on = (lit: number): boolean => (lit > 0 ? model[lit] === true : model[-lit] !== true)
    const rows: string[] = []
    for (let y = 0; y < this.h; y++) {
      const cells: string[] = []
      for (let x = 0; x < this.w; x++) {
        const r = this.role[this.tile(x, y)]!
        const k = r.findIndex(on)
        cells.push(cellToken(k))
      }
      rows.push(cells.join(' '))
    }
    return rows
  }
}

interface SplitterType {
  /** Colours in and out, sorted: one or two each. */
  ins: number[]
  outs: number[]
  count: number
}

function splitterTypes(network: SplitterNetwork, edgeColour: readonly number[]): SplitterType[] {
  const types = new Map<string, SplitterType>()
  const coloursOf = (edges: readonly number[]): number[] =>
    edges.map((e) => edgeColour[e]!).sort((a, b) => a - b)
  for (let s = 0; s < network.splitters; s++) {
    const ins = coloursOf(edgesTo(network, { splitter: s }))
    const outs = coloursOf(edgesFrom(network, { splitter: s }))
    const key = `${ins.join(',')}|${outs.join(',')}`
    const type = types.get(key)
    if (type) type.count++
    else types.set(key, { ins, outs, count: 1 })
  }
  return [...types.values()]
}

function countOf(colours: readonly number[]): Map<number, number> {
  const times = new Map<number, number>()
  for (const c of colours) times.set(c, (times.get(c) ?? 0) + 1)
  return times
}

function cellToken(roleIndex: number): string {
  if (roleIndex <= EMPTY) return '..'
  if (roleIndex >= LEFT) return 's^'
  const kind = 'bio'[Math.floor((roleIndex - 1) / 4)]!
  return kind + ARROW[(roleIndex - 1) % 4]!
}
