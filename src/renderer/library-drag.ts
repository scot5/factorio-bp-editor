/**
 * The drag data of a Library panel row (08 § Library panel): JSON
 * `{ kind: 'entry' | 'folder', id }`. Dropped on a folder it moves there;
 * an entry dropped on the canvas is placed as a sub-blueprint (11).
 */
export const LIBRARY_DRAG_TYPE = 'application/x-fbe-library'
