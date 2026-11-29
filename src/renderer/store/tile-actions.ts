import { setTiles } from '@core/edit'
import type { Position } from '@core/geometry'
import { useDocuments, type CommandResult } from './documents'
import { useTool } from './tool'

/**
 * The tile brush's action (docs/spec/05-editing.md § Tiles): lays the held
 * tile on the cells, or removes the tiles there, in the active blueprint.
 * The cells of one drag share a `stroke` and are one undo step.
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
  return useDocuments.getState().runCommand(setTiles, {
    path: doc.activePath,
    cells,
    name: erase ? null : tile,
    stroke
  })
}
