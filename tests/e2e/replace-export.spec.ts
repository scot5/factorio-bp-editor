import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { decode, encode, type BlueprintEnvelope, type JsonObject } from '../../src/core/codec'
import type { Blueprint, BlueprintEntity } from '../../src/core/model'
import { materialise, type Instance } from '../../src/core/subbp'
import { launchApp, openPanel } from './launch'

/**
 * Replacing a blueprint with the game's own re-export of it
 * (docs/spec/11-sub-blueprints.md § Replacing the parent), with real strings:
 * `tests/corpus/replacement-bug/original.txt` is the user's grid as exported
 * from the editor, `factorio-export.txt` the same grid imported into the game
 * and exported again, and the other files its three sub-blueprint sources.
 */

const corpus = (name: string): string =>
  readFileSync(join(__dirname, '../corpus/replacement-bug', `${name}.txt`), 'utf8').trim()
const blueprintOf = (text: string): Blueprint =>
  (decode(text) as { blueprint: JsonObject }).blueprint as unknown as Blueprint

const GRID_ID = '00000000-0000-4000-8000-000000000001'
/** The grid's sub-blueprints, in the order they were placed. */
const SOURCES = [
  {
    id: '00000000-0000-4000-8000-000000000002',
    file: 'requester',
    title: 'Requester',
    offset: { x: 0, y: 50 }
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    file: 'inner',
    title: 'Inner',
    offset: { x: 25, y: 23 }
  },
  {
    id: '00000000-0000-4000-8000-000000000004',
    file: 'quality-provider',
    title: 'Quality Provider',
    offset: { x: 0, y: -50 }
  }
]

/** The grid's links: each source entity points at the grid entity at its spot, shared when another holds it. */
function gridInstances(): Instance[] {
  const at = (e: BlueprintEntity, dx = 0, dy = 0): string =>
    `${e.name}@${e.position.x + dx},${e.position.y + dy}:${e.direction ?? 0}`
  const grid = new Map(
    (blueprintOf(corpus('original')).entities ?? []).map((e) => [at(e), e.entity_number])
  )
  const held = new Set<number>()
  return SOURCES.map(({ id, file, title, offset }, n) => {
    const { blueprint, hash } = materialise({
      title,
      blueprint: blueprintOf(corpus(file)) as unknown as JsonObject
    })
    const members: Instance['members'] = []
    const shared: { src: number; entity: number }[] = []
    for (const e of blueprint.entities ?? []) {
      const entity = grid.get(at(e, offset.x, offset.y))
      if (entity === undefined) throw new Error(`${title}: no ${at(e)} in the grid`)
      if (held.has(entity)) shared.push({ src: e.entity_number, entity })
      else members.push({ entity, src: e.entity_number, name: e.name, at: { ...e.position } })
      held.add(entity)
    }
    return {
      id: `instance-${n + 1}`,
      source: id,
      title,
      placement: { turns: 0, mirror: false, offset },
      members,
      ...(shared.length ? { shared } : {}),
      tiles: [],
      parameters: [],
      hash
    }
  })
}

/** A user-data folder whose library holds the grid, with its links, and its sources. */
function seedLibrary(): string {
  const userData = mkdtempSync(join(tmpdir(), 'fbe-e2e-'))
  const entries = join(userData, 'library', 'entries')
  mkdirSync(entries, { recursive: true })
  const now = '2026-12-12T10:00:00.000Z'
  const entry = (id: string, title: string, slot: number): object => ({
    id,
    title,
    kind: 'blueprint',
    folder: null,
    slot,
    createdAt: now,
    updatedAt: now
  })
  for (const s of SOURCES) writeFileSync(join(entries, `${s.id}.txt`), corpus(s.file))
  writeFileSync(join(entries, `${GRID_ID}.txt`), corpus('original'))
  writeFileSync(
    join(entries, `${GRID_ID}.links.json`),
    JSON.stringify({ version: 2, instances: gridInstances() })
  )
  writeFileSync(
    join(userData, 'library', 'index.json'),
    JSON.stringify({
      version: 2,
      folders: [],
      entries: [
        { ...entry(GRID_ID, 'Grid', 0), uses: SOURCES.map((s) => s.id) },
        ...SOURCES.map((s, i) => entry(s.id, s.title, i + 1))
      ]
    })
  )
  return userData
}

async function withGrid(run: (page: Page) => Promise<void>): Promise<void> {
  const app = await launchApp(seedLibrary())
  try {
    const page = await app.firstWindow()
    await page.waitForSelector('[data-testid="blueprint-canvas"] canvas')
    await openPanel(page, 'library')
    await page.getByTestId('library-entry').filter({ hasText: 'Grid' }).dblclick()
    await expect(page.getByTestId('entity-count')).toHaveText(/^5[,.]?197 entities$/)
    await expectInstances(page, 3)
    await run(page)
  } finally {
    await app.close()
  }
}

const expectInstances = (page: Page, n: number): Promise<void> =>
  expect(page.locator('[data-testid="blueprint-canvas"] canvas')).toHaveAttribute(
    'data-instances',
    `${n} stale 0 missing 0`
  )

async function replaceWith(page: Page, text: string): Promise<void> {
  await page.getByTestId('replace-button').click()
  await page.getByTestId('replace-text').fill(text)
  await page.getByTestId('replace-submit').click()
}

test("the game's re-export of an unchanged blueprint keeps every sub-blueprint", async () => {
  await withGrid(async (page) => {
    await replaceWith(page, corpus('factorio-export'))
    // No choices to make: the game only wrote out defaults.
    await expect(page.getByTestId('replace-dialog')).toBeHidden()
    await expectInstances(page, 3)
    await expect(page.getByTestId('dirty')).toHaveCount(1)
  })
})

test('sub-blueprints that share entities can each be re-added', async () => {
  // Really changed in the game: a belt of the Requester and one of the Quality Provider turned.
  const envelope = decode(corpus('factorio-export')) as BlueprintEnvelope & {
    blueprint: JsonObject
  }
  const entities = envelope.blueprint['entities'] as unknown as BlueprintEntity[]
  const original = blueprintOf(corpus('original')).entities ?? []
  const byNumber = new Map(original.map((e) => [e.entity_number, e]))
  const [requester, , provider] = gridInstances()
  for (const instance of [requester!, provider!]) {
    const member = instance.members.find((m) => m.name === 'express-transport-belt')!
    const { x, y } = byNumber.get(member.entity)!.position
    const belt = entities.find(
      (e) => e.name === member.name && e.position.x === x && e.position.y === y
    )!
    belt.direction = ((belt.direction ?? 0) + 8) % 16
  }

  await withGrid(async (page) => {
    await replaceWith(page, encode(envelope))
    const rows = page.getByTestId('replace-row')
    await expect(rows).toHaveText([
      /^Requester: 1 part changed/,
      /^Quality Provider: 1 part changed/
    ])
    // Each can be re-added, also when the other is unmarked.
    for (const i of [0, 1]) await expect(rows.nth(i).getByTestId('replace-restore')).toBeEnabled()
    await expect(page.getByTestId('replace-blocked')).toHaveCount(0)
    await rows.nth(0).getByTestId('replace-unmark').check()
    await rows.nth(1).getByTestId('replace-restore').check()
    await page.getByTestId('replace-apply').click()
    await expect(page.getByTestId('replace-dialog')).toBeHidden()
    await expect(page.getByTestId('entity-count')).toHaveText(/^5[,.]?197 entities$/)
    await expectInstances(page, 2)
  })
})
