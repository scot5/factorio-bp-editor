import { describe, expect, it } from 'vitest'
import { decode, type BlueprintEnvelope, type JsonObject } from '@core/codec'
import { deleteEntities, emptyHistory, execute, needsRenumber, prepareExport } from '@core/edit'
import { migrate1to2 } from '@core/migrate'
import { findAll, type Blueprint } from '@core/model'
import { fallbackPrototypeLookup as lookup } from '@core/prototypes'
import { loadCorpus } from './corpus'

/** Export renumbering over the corpus (docs/spec/05-editing.md § Export). */

const corpus = loadCorpus()

function imported(text: string): BlueprintEnvelope {
  return migrate1to2(decode(text)).envelope
}

/** Every `entity_number` a blueprint refers to outside its entity list. */
function references(blueprint: Blueprint): number[] {
  const refs: number[] = []
  for (const w of blueprint.wires ?? []) refs.push(w[0], w[2])
  for (const s of (blueprint['schedules'] as JsonObject[] | undefined) ?? [])
    refs.push(...((s['locomotives'] as number[] | undefined) ?? []))
  for (const c of (blueprint['stock_connections'] as JsonObject[] | undefined) ?? [])
    for (const key of ['stock', 'front', 'back'])
      if (typeof c[key] === 'number') refs.push(c[key] as number)
  return refs
}

describe('export renumbering over the corpus', () => {
  it.each(corpus.map((f) => [f.name, f] as const))(
    '%s exports unchanged when unedited',
    (_, file) => {
      const envelope = imported(file.text)
      expect(prepareExport(envelope)).toBe(envelope)
    }
  )

  it.each(
    corpus.flatMap((file) =>
      findAll(imported(file.text), 'blueprint')
        .filter((node) => ((node.payload as Blueprint).entities?.length ?? 0) >= 3)
        .slice(0, 3)
        .map((node) => [`${file.name} ${node.path.join('/')}`, file, node.path] as const)
    )
  )('%s is dense after a delete', (_, file, path) => {
    let envelope = imported(file.text)
    const result = execute(envelope, emptyHistory(), deleteEntities, {
      path,
      indexes: [0],
      lookup
    })
    if (!result.ok) throw new Error(result.message)
    envelope = result.envelope
    const before = findAll(envelope, 'blueprint').find((n) => n.path.join('/') === path.join('/'))!
      .payload as Blueprint
    expect(needsRenumber(before)).toBe(true)
    const after = findAll(prepareExport(envelope), 'blueprint').find(
      (n) => n.path.join('/') === path.join('/')
    )!.payload as Blueprint
    expect(needsRenumber(after)).toBe(false)
    expect(Object.keys(after)).toEqual(Object.keys(before))
    // Delete leaves no dangling references, so nothing is dropped.
    expect(references(after)).toHaveLength(references(before).length)
    const count = after.entities!.length
    for (const n of references(after)) expect(n >= 1 && n <= count).toBe(true)
  })
})
