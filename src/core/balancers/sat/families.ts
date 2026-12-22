import { validateNetwork, type NetworkEdge, type NetworkEnd, type SplitterNetwork } from './network'

/**
 * Splitter network families for every n → m balancer
 * (docs/spec/06-analysis.md § 9 Balancer generation, Network families).
 * Each family is coloured so that any layout keeping the colours has the
 * family's properties: edges of one colour are interchangeable
 * (`SplitterNetwork.colours`).
 *
 * - Butterfly 2^k → 2^k: balanced (see `butterflyStage`).
 * - Beneš 2^k → 2^k: a butterfly and its mirror sharing the middle layer;
 *   balanced and rearrangeable, so throughput-unlimited (see `benesStage`).
 * - Other sizes put n inputs into the slots of a 2^k stage. Outputs the
 *   request does not need loop back into free slots, slots nobody fills
 *   stay empty (their splitters drop out), and belts are merged (a splitter
 *   with one output) where there are more inputs than outputs.
 */

/** A belt waiting for its end: where it starts and its colour. */
interface Belt {
  from: NetworkEnd | Hole
  colour: number
}

/** The start of a loop, filled in once the output it comes from exists. */
interface Hole {
  hole: number
}

/** A stage's input or output: a belt, or nothing (a free slot). */
type Slot = Belt | null

const isHole = (from: NetworkEnd | Hole): from is Hole => 'hole' in from

class Builder {
  readonly edges: NetworkEdge[] = []
  readonly colours: number[] = []
  splitters = 0
  private nextColour = 0
  /** holeEdges[k]: the edge loop k starts. */
  private readonly holeEdges: number[] = []
  private holes = 0
  private readonly mergeColours = new Map<string, number>()

  /** `count` new colours; returns the first. */
  colour(count = 1): number {
    const first = this.nextColour
    this.nextColour += count
    return first
  }

  /** A loop's end: a belt whose start `fill` sets later. */
  hole(colour: number): Belt {
    return { from: { hole: this.holes++ }, colour }
  }

  /** Points a loop's start at the splitter `belt` comes from. */
  fill(loop: Belt, belt: Belt): void {
    if (!isHole(loop.from) || isHole(belt.from)) throw new Error('fill takes a hole and a belt')
    const edge = this.holeEdges[loop.from.hole]
    if (edge === undefined) throw new Error('The loop was never connected')
    this.edges[edge]!.from = belt.from
  }

  /** Connects a belt to its end. */
  end(belt: Belt, to: NetworkEnd): void {
    if (isHole(belt.from)) this.holeEdges[belt.from.hole] = this.edges.length
    this.edges.push({ from: belt.from as NetworkEnd, to })
    this.colours.push(belt.colour)
  }

  /**
   * A splitter taking the belts given (nulls are free halves), sending one
   * belt per colour in `outs`. With no belt in, there is no splitter: every
   * output is null.
   */
  splitter(ins: readonly Slot[], outs: readonly number[]): Slot[] {
    const taken = ins.filter((b): b is Belt => b !== null)
    if (taken.length === 0) return outs.map(() => null)
    const s = this.splitters++
    for (const b of taken) this.end(b, { splitter: s })
    return outs.map((colour) => ({ from: { splitter: s }, colour }))
  }

  /** Merges two belts with a one-output splitter; the colour depends only on theirs. */
  merge(a: Belt, b: Belt): Belt {
    const key = [a.colour, b.colour].sort((x, y) => x - y).join(',')
    let colour = this.mergeColours.get(key)
    if (colour === undefined) {
      colour = this.colour()
      this.mergeColours.set(key, colour)
    }
    return this.splitter([a, b], [colour])[0]!
  }

  /** Merges belts, first two first, until `count` are left. */
  mergeTo(belts: readonly Belt[], count: number): Belt[] {
    const queue = [...belts]
    while (queue.length > count) {
      const a = queue.shift()!
      const b = queue.shift()!
      queue.push(this.merge(a, b))
    }
    return queue
  }

  build(inputs: number, outputs: number): SplitterNetwork {
    const network = {
      inputs,
      outputs,
      splitters: this.splitters,
      edges: this.edges,
      colours: this.colours
    }
    validateNetwork(network)
    return network
  }
}

const isPowerOf2 = (n: number): boolean => Number.isInteger(Math.log2(n))
const nextPowerOf2 = (n: number): number => 2 ** Math.ceil(Math.log2(n))

/**
 * A 2^k butterfly on the slots: k layers of splitters, layer j pairing the
 * slots whose numbers differ in bit j. Coloured as a recursive balancer: a
 * layer sends one output of each splitter into one half-size balancer and the
 * other into a second, so an edge out of layer j < k − 1 at slot p has the
 * colour (j, p mod 2^(j+1)) and the last layer's outputs share one colour.
 * Any layout keeping those colours is balanced.
 */
function butterflyStage(b: Builder, slots: readonly Slot[]): Slot[] {
  const size = slots.length
  const layers = Math.log2(size)
  // Colours 0 to size − 3 for the sub-balancers, size − 2 for the outputs.
  const base = b.colour(size - 1)
  let line = [...slots]
  for (let j = 0; j < layers; j++) {
    const bit = 1 << j
    const colourAt = (p: number): number =>
      j === layers - 1 ? base + size - 2 : base + 2 * bit - 2 + (p % (2 * bit))
    const next = [...line]
    for (let i = 0; i < size; i++) {
      if (i & bit) continue
      const [x, y] = b.splitter([line[i]!, line[i | bit]!], [colourAt(i), colourAt(i | bit)])
      next[i] = x!
      next[i | bit] = y!
    }
    line = next
  }
  return line
}

/**
 * A 2^k Beneš network on the slots: a layer of splitters that sends one
 * output of each into an upper and the other into a lower half-size Beneš
 * network, then a layer that takes one belt from each. Coloured the same way,
 * per sub-network: its first layer's outputs (one colour per half) and its
 * last layer's outputs. Any layout keeping those colours has the same
 * recursive shape, so it is balanced and rearrangeable: any k inputs reach
 * any k outputs on separate belts (throughput-unlimited).
 */
function benesStage(b: Builder, slots: readonly Slot[]): Slot[] {
  if (slots.length === 2) {
    const out = b.colour()
    return b.splitter(slots, [out, out])
  }
  const half = slots.length / 2
  const up = b.colour()
  const down = b.colour()
  const upper: Slot[] = []
  const lower: Slot[] = []
  for (let i = 0; i < half; i++) {
    const [x, y] = b.splitter([slots[2 * i]!, slots[2 * i + 1]!], [up, down])
    upper.push(x!)
    lower.push(y!)
  }
  const fromUpper = benesStage(b, upper)
  const fromLower = benesStage(b, lower)
  const out = b.colour()
  return fromUpper.flatMap((u, i) => b.splitter([u, fromLower[i]!], [out, out]))
}

type Stage = (b: Builder, slots: readonly Slot[]) => Slot[]

/** The network's input belts, all of one colour. */
function inputBelts(b: Builder, n: number): Belt[] {
  const colour = b.colour()
  return Array.from({ length: n }, (_, i) => ({ from: { input: i }, colour }))
}

/**
 * Runs `stage` on 2^k slots: the belts first, then `loops` loops, then free
 * slots. The stage's last `loops` outputs feed the loops back; the others
 * are returned.
 */
function withLoops(
  b: Builder,
  stage: Stage,
  belts: readonly Belt[],
  size: number,
  loops: number
): Belt[] {
  const loopColour = b.colour()
  const holes = Array.from({ length: loops }, () => b.hole(loopColour))
  const free = Array.from({ length: size - belts.length - loops }, () => null)
  const outs = stage(b, [...belts, ...holes, ...free])
  const kept = outs.slice(0, size - loops)
  holes.forEach((h, k) => b.fill(h, outs[size - loops + k]!))
  if (kept.some((o) => o === null)) throw new Error('A stage output carries nothing')
  return kept as Belt[]
}

function endOutputs(b: Builder, belts: readonly Belt[]): void {
  belts.forEach((belt, o) => b.end(belt, { output: o }))
}

function checkSize(n: number, m: number): void {
  for (const k of [n, m]) {
    if (!Number.isInteger(k) || k < 1) throw new Error('inputs and outputs must be at least 1')
  }
  if (n === 1 && m === 1) throw new Error('1 → 1 is a belt, not a balancer')
}

/** The 2^k → 2^k butterfly balancer. TU only at 2 → 2, which is one splitter. */
export function butterflyNetwork(size: number): SplitterNetwork {
  if (!isPowerOf2(size) || size < 2) throw new Error('size must be a power of 2, ≥ 2')
  const b = new Builder()
  endOutputs(b, butterflyStage(b, inputBelts(b, size)) as Belt[])
  return b.build(size, size)
}

/** The 2^k → 2^k Beneš network: balanced and throughput-unlimited. */
export function benesNetwork(size: number): SplitterNetwork {
  if (!isPowerOf2(size) || size < 2) throw new Error('size must be a power of 2, ≥ 2')
  const b = new Builder()
  endOutputs(b, benesStage(b, inputBelts(b, size)) as Belt[])
  return b.build(size, size)
}

/**
 * A balanced n → m network, small rather than TU: with more inputs than
 * outputs, the inputs are merged down to m belts first. Then a butterfly of
 * 2^k ≥ m slots takes the belts, with its 2^k − m spare outputs looped back
 * into free slots. A balancer's outputs each get the same share of every
 * slot, whatever it carries, so the m outputs share every input evenly.
 * m = 1 is a tree of merges.
 */
export function balancerNetwork(n: number, m: number): SplitterNetwork {
  checkSize(n, m)
  const b = new Builder()
  const belts = b.mergeTo(inputBelts(b, n), m)
  if (m === 1) {
    endOutputs(b, belts)
  } else {
    const size = nextPowerOf2(m)
    endOutputs(b, withLoops(b, butterflyStage, belts, size, size - m))
  }
  return b.build(n, m)
}

/**
 * A throughput-unlimited n → m network, built on Beneš stages.
 *
 * - n → 1: a tree of merges (TU, since one belt goes out).
 * - Otherwise the inputs go in blocks of at most m, each into a TU b → m
 *   stage: a Beneš of 2^k ≥ m slots with its spare outputs looped back. Each
 *   stage gives every one of its m outputs the same share of each of its
 *   inputs, and output g merges output g of every block. Any k ≤ m inputs
 *   reach k different positions on separate belts, since each block can send
 *   its inputs to any positions, so the whole is TU. With n ≤ m it is one block.
 */
export function tuBalancerNetwork(n: number, m: number): SplitterNetwork {
  checkSize(n, m)
  const b = new Builder()
  const inputs = inputBelts(b, n)
  if (m === 1) {
    endOutputs(b, b.mergeTo(inputs, 1))
    return b.build(n, m)
  }
  const size = nextPowerOf2(m)
  const blocks: Belt[][] = []
  for (let i = 0; i < n; i += m) {
    blocks.push(withLoops(b, benesStage, inputs.slice(i, i + m), size, size - m))
  }
  endOutputs(
    b,
    Array.from(
      { length: m },
      (_, g) =>
        b.mergeTo(
          blocks.map((block) => block[g]!),
          1
        )[0]!
    )
  )
  return b.build(n, m)
}
