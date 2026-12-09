import { ROOT_PATH } from '@core/model'
import { setTiles } from '@core/edit'
import type { Position } from '@core/geometry'
import { useDocuments, type CommandResult } from './documents'
import { unlockedCells } from './subbp'
import { useTool } from './tool'

/**
 * The tile brush's action (docs/spec/05-editing.md § Tiles): lays the held
 * tile on the cells, or removes the tiles there, in the active blueprint.
 * The cells of one drag share a `stroke` and are one undo step. Cells of
 * sub-blueprints are skipped (11 § Locking), and the result says how many.
 */
export function paintTiles(
  cells: readonly Position[],
  erase: boolean,
  stroke: number
): CommandResult {
  const { documents, activeId } = useDocuments.getState()
  const doc = documents.find((d) => d.id === activeId)
  const tile = useTool.getState().tile
  if (!doc || !tile || cells.length === 0) return { ok: true, warnings: [] }
  const free = unlockedCells(doc, cells)
  const tiles = free.skipped === 1 ? '1 tile' : String(free.skipped) + ' tiles'
  const note = free.skipped ? [`Skipped ${tiles} of sub-blueprints.`] : []
  if (!free.cells.length) return { ok: true, warnings: note }
  const result = useDocuments.getState().runCommand(setTiles, {
    path: ROOT_PATH,
    cells: free.cells,
    name: erase ? null : tile,
    stroke
  })
  return result.ok ? { ok: true, warnings: [...result.warnings, ...note] } : result
}
