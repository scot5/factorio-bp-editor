import { describe, expect, it } from 'vitest'
import { decode, encode, type BlueprintEnvelope } from '../codec'
import { fallbackPrototypeLookup } from '../prototypes'
import {
  HISTORY_FILE_VERSION,
  deleteEntities,
  emptyHistory,
  execute,
  historyFile,
  readHistoryFile,
  redo,
  setLabel,
  undo,
  type History
} from '.'

const start: BlueprintEnvelope = {
  blueprint: {
    item: 'blueprint',
    entities: [
      { entity_number: 1, name: 'iron-chest', position: { x: 0.5, y: 0.5 } },
      { entity_number: 2, name: 'iron-chest', position: { x: 2.5, y: 0.5 } }
    ],
    version: 562954250027018
  }
}

/** Three edits: a label, a deletion, and clearing the label again. */
function edited(): { envelope: BlueprintEnvelope; history: History } {
  let envelope = start
  let history = emptyHistory()
  const run = <A>(command: Parameters<typeof execute<A>>[2], args: A): void => {
    const result = execute(envelope, history, command, args, { now: 0 })
    if (!result.ok) throw new Error(result.message)
    ;({ envelope, history } = result)
  }
  run(setLabel, { path: [], text: 'Chests' })
  run(deleteEntities, { path: [], indexes: [0], lookup: fallbackPrototypeLookup })
  run(setLabel, { path: [], text: '' })
  return { envelope, history }
}

/** Saves through JSON and reads back, as the library does. */
const throughDisk = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

describe('history files', () => {
  it('survive a save and reload: undo steps back to the start on the decoded string', () => {
    const { envelope, history } = edited()
    const saved = historyFile(history, history.undo.at(-1)!.id)
    const restored = readHistoryFile(throughDisk(saved))!
    expect(restored).toEqual(saved.history)

    let state = decode(encode(envelope))
    let h = restored
    for (let i = 0; i < 3; i++) {
      const step = undo(state, h)!
      ;({ envelope: state, history: h } = step)
    }
    expect(encode(state)).toBe(encode(start))
    const again = redo(state, h)!
    expect(Object.keys(again.envelope['blueprint']!)).toEqual([
      'item',
      'entities',
      'label',
      'version'
    ])
  })

  it('records the saved step as clean', () => {
    const { history } = edited()
    expect(historyFile(history, 2).history.cleanId).toBe(2)
  })

  it('drops redo steps, then the oldest undo steps, when too large', () => {
    const { envelope, history } = edited()
    const withRedo = undo(envelope, history)!.history
    const one = JSON.stringify(withRedo.undo[1]).length
    const trimmed = historyFile(withRedo, 0, one + 1).history
    expect(trimmed.redo).toEqual([])
    expect(trimmed.undo.map((e) => e.id)).toEqual([withRedo.undo[1]!.id])
  })

  it('refuses anything malformed', () => {
    const { history } = edited()
    const good = throughDisk(historyFile(history, 0)) as { history: History }
    expect(readHistoryFile({ ...good, version: 2 })).toBeNull()
    expect(
      readHistoryFile({ version: HISTORY_FILE_VERSION, history: { ...good.history, nextId: 1 } })
    ).toBeNull()
    const dup = { ...good.history, undo: [good.history.undo[0], good.history.undo[0]] }
    expect(readHistoryFile({ version: HISTORY_FILE_VERSION, history: dup })).toBeNull()
    const badPatch = structuredClone(good)
    ;(badPatch.history.undo[0]!.patches as unknown[])[0] = { op: 'evil', path: [] }
    expect(readHistoryFile(badPatch)).toBeNull()
    expect(readHistoryFile('nope')).toBeNull()
  })
})
