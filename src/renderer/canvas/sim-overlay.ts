import { Container, Graphics, Sprite, Text, TextStyle, type Texture } from 'pixi.js'
import type { EntityLayout } from '@core/model'
import type { SignalId } from '@core/sim'
import { formatCount, type SimEntityView } from '../sim/view'
import type { Camera } from './camera'

/**
 * The circuit debugger's entity overlays (docs/spec/09-circuit-debugger.md
 * § Canvas in debug mode): lit lamps in their colour, enabled/disabled marks
 * on entities with an enable condition, and output badges (the largest
 * signal and "+N"). Lamps and marks are drawn in world space; badges in
 * screen space, so their text stays sharp.
 */

export interface SimView {
  tick: number
  /** Wires (blueprint `wires` indexes) on networks carrying signals; null turns the wire overlay off. */
  activeWires: ReadonlySet<number> | null
  /** By `entity_number`; null turns the entity overlays off. */
  entities: ReadonlyMap<number, SimEntityView> | null
  /** What the breakpoints that paused the run read: entities and wires, highlighted. */
  hit: { entities: ReadonlySet<number>; wires: ReadonlySet<number> } | null
  icon(signal: SignalId): string | null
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
}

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
      if (badge) this.drawBadge(used++, e, badge, camera, view, texture)
    }
    return used
  }

  private drawBadge(
    i: number,
    e: EntityLayout,
    badge: NonNullable<SimEntityView['badge']>,
    camera: Camera,
    view: SimView,
    texture: (url: string) => Texture | null
  ): void {
    const b = this.badges[i] ?? this.createBadge()
    const url = view.icon(badge.signal)
    const tex = url ? texture(url) : null
    b.icon.visible = tex !== null
    if (tex) {
      // Size after the texture: Pixi keeps the scale, not the size, across texture changes.
      b.icon.texture = tex
      b.icon.width = BADGE_ICON
      b.icon.height = BADGE_ICON
    }
    b.text.text = formatCount(badge.count) + (badge.more > 0 ? ` +${badge.more}` : '')
    const iconW = tex ? BADGE_ICON + 2 : 0
    const width = BADGE_PAD * 2 + iconW + b.text.width
    b.icon.position.set(BADGE_PAD, (BADGE_HEIGHT - BADGE_ICON) / 2)
    b.text.position.set(BADGE_PAD + iconW, (BADGE_HEIGHT - b.text.height) / 2)
    b.bg.clear()
    b.bg.roundRect(0, 0, width, BADGE_HEIGHT, 4).fill({ color: BADGE_BG, alpha: 0.85 })
    const cx = ((e.box.left + e.box.right) / 2 - camera.x) * camera.scale
    const top = (e.box.top - camera.y) * camera.scale
    b.root.position.set(Math.round(cx - width / 2), Math.round(top - BADGE_HEIGHT / 2))
    b.root.visible = true
  }

  private createBadge(): Badge {
    const root = new Container()
    const bg = new Graphics()
    const icon = new Sprite()
    const text = new Text({ text: '', style: this.style })
    root.addChild(bg, icon, text)
    this.screen.addChild(root)
    const badge = { root, bg, icon, text }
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
