import { Container, Graphics, Sprite, Text, TextStyle, type Texture } from 'pixi.js'
import type { EntityLayout } from '@core/model'
import type { SignalId } from '@core/sim'
import { formatCount, type SimEntityView } from '../sim/view'
import type { Camera } from './camera'

/**
 * The circuit debugger's entity overlays (docs/spec/09-circuit-debugger.md
 * § Canvas in debug mode): lit lamps in their colour, enabled/disabled marks
 * on entities with an enable condition, output badges (the largest signal
 * and "+N"), and the stopped train under each stop (its id and largest
 * cargo). Lamps and marks are drawn in world space; badges in screen space,
 * so their text stays sharp.
 */

export interface SimView {
  tick: number
  /** Wires (blueprint `wires` indexes) on networks carrying signals; null turns the wire overlay off. */
  activeWires: ReadonlySet<number> | null
  /** By `entity_number`; null turns the entity overlays off. */
  entities: ReadonlyMap<number, SimEntityView> | null
  /** What the breakpoints that paused the run read: entities and wires, highlighted. */
  hit: { entities: ReadonlySet<number>; wires: ReadonlySet<number> } | null
  /** The train stopped at each stop, by the stop's `entity_number`; null with the entity overlays off. */
  stopped: ReadonlyMap<number, StoppedTrain> | null
  icon(signal: SignalId): string | null
}

/** A train at a stop: its id, and its cargo's largest signal and how many more there are. */
export interface StoppedTrain {
  train: number
  cargo?: { signal: SignalId; count: number }
  more: number
}

const ENABLED_COLOR = 0x5ad15a
const DISABLED_COLOR = 0xe0533f
const MARK_OUTLINE = 0x101010
/** Breakpoint hits: the app's accent (04 § Theming). */
export const HIT_COLOR = 0xffa200
const BADGE_BG = 0x14161a
const BADGE_MIN_SCALE = 24 // px/tile: below this, badges are skipped
const MAX_BADGES = 400
const BADGE_ICON = 14 // px
const BADGE_PAD = 3 // px
const BADGE_HEIGHT = 18 // px

interface Badge {
  root: Container
  bg: Graphics
  icon: Sprite
  text: Text
  /** A second icon and text (a stopped train's cargo after its id). */
  icon2: Sprite
  text2: Text
}

/** What a badge shows: an icon (none without a texture) and text. */
interface BadgePart {
  tex: Texture | null
  text: string
}

const more = (n: number): string => (n > 0 ? ` +${n}` : '')

export class SimOverlay {
  /** Lamps and marks, in the world container. */
  readonly world = new Graphics()
  /** Badges, on the stage above everything. */
  readonly screen = new Container()
  private readonly badges: Badge[] = []
  private readonly style = new TextStyle({
    fontFamily: 'system-ui, Segoe UI, sans-serif',
    fontSize: 11,
    fill: 0xffffff
  })

  /** Draws the overlays for the visible entities; returns how many lamps are lit. */
  draw(
    view: SimView | null,
    visible: readonly EntityLayout[],
    camera: Camera,
    texture: (url: string) => Texture | null
  ): number {
    this.world.clear()
    if (view?.hit) this.drawHits(view.hit.entities, visible)
    const entities = view?.entities
    let lit = 0
    let used = 0
    if (view && entities) {
      lit = this.drawStates(entities, visible)
      if (camera.scale >= BADGE_MIN_SCALE)
        used = this.drawBadges(entities, visible, camera, view, texture)
    }
    if (view?.stopped && camera.scale >= BADGE_MIN_SCALE)
      used = this.drawTrains(used, view.stopped, visible, camera, view, texture)
    for (let i = used; i < this.badges.length; i++) this.badges[i]!.root.visible = false
    return lit
  }

  private drawHits(hit: ReadonlySet<number>, visible: readonly EntityLayout[]): void {
    const g = this.world
    let any = false
    for (const e of visible) {
      if (!hit.has(e.entity.entity_number)) continue
      const { left, top, right, bottom } = e.box
      g.rect(left - 0.1, top - 0.1, right - left + 0.2, bottom - top + 0.2)
      any = true
    }
    if (any) g.fill({ color: HIT_COLOR, alpha: 0.18 }).stroke({ color: HIT_COLOR, width: 0.1 })
  }

  /** Lamps and enabled marks; returns how many lamps are lit. */
  private drawStates(
    entities: ReadonlyMap<number, SimEntityView>,
    visible: readonly EntityLayout[]
  ): number {
    let lit = 0
    for (const e of visible) {
      const v = entities.get(e.entity.entity_number)
      if (v?.lamp) {
        drawLamp(this.world, e, v.lamp)
        lit++
      }
      if (v?.enabled !== undefined) drawMark(this.world, e, v.enabled)
    }
    return lit
  }

  /** Output badges, at most MAX_BADGES; returns how many were drawn. */
  private drawBadges(
    entities: ReadonlyMap<number, SimEntityView>,
    visible: readonly EntityLayout[],
    camera: Camera,
    view: SimView,
    texture: (url: string) => Texture | null
  ): number {
    let used = 0
    for (const e of visible) {
      if (used >= MAX_BADGES) break
      const badge = entities.get(e.entity.entity_number)?.badge
      if (!badge) continue
      const url = view.icon(badge.signal)
      this.drawBadge(used++, e, e.box.top, camera, {
        tex: url ? texture(url) : null,
        text: formatCount(badge.count) + more(badge.more)
      })
    }
    return used
  }

  /** Under each stop with a stopped train: "#id", then its largest cargo signal and "+N". */
  private drawTrains(
    first: number,
    stopped: ReadonlyMap<number, StoppedTrain>,
    visible: readonly EntityLayout[],
    camera: Camera,
    view: SimView,
    texture: (url: string) => Texture | null
  ): number {
    let used = first
    for (const e of visible) {
      if (used >= MAX_BADGES) break
      const t = stopped.get(e.entity.entity_number)
      if (!t) continue
      const url = t.cargo ? view.icon(t.cargo.signal) : null
      const cargo = t.cargo
        ? { tex: url ? texture(url) : null, text: formatCount(t.cargo.count) + more(t.more) }
        : undefined
      this.drawBadge(used++, e, e.box.bottom, camera, { tex: null, text: `#${t.train}` }, cargo)
    }
    return used
  }

  /** A badge centred on the entity at `y` (tiles): an icon and text, and optionally a second pair. */
  private drawBadge(
    i: number,
    e: EntityLayout,
    y: number,
    camera: Camera,
    main: BadgePart,
    extra?: BadgePart
  ): void {
    const b = this.badges[i] ?? this.createBadge()
    const tex = main.tex
    b.icon.visible = tex !== null
    if (tex) {
      // Size after the texture: Pixi keeps the scale, not the size, across texture changes.
      b.icon.texture = tex
      b.icon.width = BADGE_ICON
      b.icon.height = BADGE_ICON
    }
    b.text.text = main.text
    const iconW = tex ? BADGE_ICON + 2 : 0
    b.icon.position.set(BADGE_PAD, (BADGE_HEIGHT - BADGE_ICON) / 2)
    b.text.position.set(BADGE_PAD + iconW, (BADGE_HEIGHT - b.text.height) / 2)
    let width = BADGE_PAD * 2 + iconW + b.text.width
    b.icon2.visible = extra?.tex != null
    b.text2.visible = extra !== undefined
    if (extra) {
      let x = BADGE_PAD + iconW + b.text.width + 4
      if (extra.tex) {
        b.icon2.texture = extra.tex
        b.icon2.width = BADGE_ICON
        b.icon2.height = BADGE_ICON
        b.icon2.position.set(x, (BADGE_HEIGHT - BADGE_ICON) / 2)
        x += BADGE_ICON + 2
      }
      b.text2.text = extra.text
      b.text2.position.set(x, (BADGE_HEIGHT - b.text2.height) / 2)
      width = x + b.text2.width + BADGE_PAD
    }
    b.bg.clear()
    b.bg.roundRect(0, 0, width, BADGE_HEIGHT, 4).fill({ color: BADGE_BG, alpha: 0.85 })
    const cx = ((e.box.left + e.box.right) / 2 - camera.x) * camera.scale
    const top = (y - camera.y) * camera.scale
    b.root.position.set(Math.round(cx - width / 2), Math.round(top - BADGE_HEIGHT / 2))
    b.root.visible = true
  }

  private createBadge(): Badge {
    const root = new Container()
    const bg = new Graphics()
    const icon = new Sprite()
    const text = new Text({ text: '', style: this.style })
    const icon2 = new Sprite()
    const text2 = new Text({ text: '', style: this.style })
    root.addChild(bg, icon, text, icon2, text2)
    this.screen.addChild(root)
    const badge = { root, bg, icon, text, icon2, text2 }
    this.badges.push(badge)
    return badge
  }
}

function drawLamp(g: Graphics, e: EntityLayout, color: number): void {
  const { left, top, right, bottom } = e.box
  const r = Math.min(right - left, bottom - top) * 0.42
  const cx = (left + right) / 2
  const cy = (top + bottom) / 2
  g.circle(cx, cy, r * 1.6).fill({ color, alpha: 0.25 })
  g.circle(cx, cy, r).fill({ color, alpha: 0.9 })
}

function drawMark(g: Graphics, e: EntityLayout, enabled: boolean): void {
  const r = 0.14
  const x = e.box.right - r - 0.06
  const y = e.box.top + r + 0.06
  g.circle(x, y, r)
    .fill({ color: enabled ? ENABLED_COLOR : DISABLED_COLOR })
    .stroke({ color: MARK_OUTLINE, width: 0.04 })
}
