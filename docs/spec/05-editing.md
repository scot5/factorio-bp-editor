# 05 — Editing

## Principles

- Every change goes through a **command**: a pure function `(doc, args) → doc` in `src/core/edit`. The UI, keyboard shortcuts and the agent all use the same commands.
- Commands run inside Immer `produce` with patches enabled. The inverse patches go on the undo stack. The forward patches tell the canvas which entities to redraw.
- Commands that would make the blueprint invalid (overlapping collision boxes, an unknown prototype) still apply, but raise **warnings** (06). The editor never silently blocks the user. Two exceptions: an edit that would make the export unreadable to the game (for example a duplicate `entity_number`) MUST be rejected, and so is an edit to the inside of a locked sub-blueprint instance, which the next update would silently undo ([11 § Locking](11-sub-blueprints.md#locking)).

## Document model

```ts
interface Document {
  id: string;
  envelope: BlueprintEnvelope;   // the decoded root (blueprint or book …)
  activePath: number[];          // index path to the blueprint being edited within a book
  history: History;              // undo/redo steps; "dirty" is derived from it (§ Undo history)
  source: { importedAt: string; originalString?: string };
}
```

Several documents can be open (tabs). Each has its own undo history.

The tab title follows the root label (plain text), falling back to the file name and then the item kind, so renaming the root renames the tab.

## Undo history

For documents in the blueprint library, the history is saved with the entry and restored when it is opened ([08](08-library.md#undo-history)).

Implemented in `src/core/edit` (`command.ts`, `history.ts`, `invariants.ts`). Everything is immutable: `execute`, `undo` and `redo` take an envelope and a `History` and return new ones.

- **Commands** are `{ name, label(args), mergeKey?(args), run(draft, args) }`. `run` changes a draft of the *whole envelope* (so book commands and entity commands share one shape) and may return `{ warnings }`. Commands address their target by book path in their arguments. A command throws `CommandRejected` to refuse an edit; any other error is a bug and propagates. **Edit state** ([10 § Edit state](10-variants.md#edit-state), `src/core/edit/state.ts`): a step's patches cover the document's `{ envelope, links }`, so variant definitions and sub-blueprint links are undoable too. Ordinary commands still get a draft of the envelope; a **state command** (`defineStateCommand`, `scope: 'state'`) gets the whole edit state. `execute(envelope, history, command, args, { links })`, `undo(envelope, history, links)` and `redo` return the new envelope and links. Stored patches start with `'envelope'` or `'links'`; the `patches` they return are the envelope ones, from the envelope root. The invariant check runs on the envelope patches. Then the sub-blueprint lock check refuses a change to the inside of an instance ([11 § Locking](11-sub-blueprints.md#locking)), unless the state command keeps the instance records itself (`ownsInstances`).
- **Rejection:** after a command runs, the blueprints its patches touch are checked for invalid or duplicate `entity_number` values (the whole envelope when a patch lies above any blueprint, e.g. a book slot is added or removed). Only problems the edit *adds* reject it, so a blueprint imported with a duplicate can still be edited. A rejected edit changes nothing and adds no step; the store returns `{ ok: false, message }` for the UI to show.
- **Steps:** each step stores forward and inverse patches, its label ("Set label"), and the `activePath` at the time. Undo and redo switch back to that blueprint (and clear the selection) when it still exists. A command that changes nothing adds no step. A new edit clears the redo stack. At most **200** steps are kept per document; older ones are dropped.
- **Merging:** consecutive edits with the same `mergeKey` less than **1 s** apart merge into one step (typing into a field, and later dragging). A step is never merged into the saved step, so the dirty state stays right.
- **Key order:** Immer's inverse of removing an object key is an `add`, which appends the key. Undoing "clear the label" would move `label` to the end of the blueprint and break the round-trip guarantee (02). Each step records the key order of every object whose keys it adds or removes, before and after, and undo and redo restore that order when the key set matches. A corpus-wide test edits and undoes every corpus string and requires the exact original encoding.
- **Dirty:** `isDirty(history)` compares the top undo step with the step recorded at the last save (`cleanId`; 0 means as imported). Exporting the *whole* document (copy or save) marks it saved; exporting only the active item does not. Undoing back to the saved state makes the document clean again. The tab shows a dot while dirty.
- **Freeze strategy:** envelopes stay deep-frozen (Immer auto-freeze, as the store already did on import). Measured on the 16,937-entity Step 7 of the rocket book: deep-freezing the decoded book once costs ~77 ms (at import); moving one entity costs 1.2 ms with auto-freeze vs 0.1 ms without, and undoing it 1.1 ms; moving all 16,937 entities 74 ms vs 61 ms (patch generation dominates). Freezing is kept for its safety, since edits only copy the changed path. Revisit for drags if per-frame edits turn out too slow.
- **After each edit** the store re-runs `validateEnvelope` (~18 ms on the whole rocket book), recomputes the title, and falls back to the default path if the active item no longer exists. The analysis worker and the canvas react to the new blueprint object as they do on import; using the forward patches for partial canvas redraws comes with the entity commands (move, delete), where it pays off.
- **Shortcuts:** `Ctrl+Z` undo; `Ctrl+Y` and `Ctrl+Shift+Z` redo. They are ignored while focus is in a text field, which keeps its own undo. Toolbar Undo / Redo buttons name the step in their tooltip.

## Command catalogue

### Entity commands

| Command | Notes |
| --- | --- |
| `place(name, position, direction, props?)` | Snap to the grid using the prototype size. Assign the next free `entity_number`. See § Place. |
| `delete(ids)` | Also removes wires that touch these entities. |
| `move(ids, dx, dy)` | Whole tiles only (2-tile steps when rails are in the selection). |
| `rotate(ids, cw \| ccw)` | Around the selection centre. Updates each entity's `direction`. Non-rotatable entities only move. |
| `mirror(ids, horizontal \| vertical)` | Sets `mirror` where the entity supports it, and mirrors fluid boxes, positions and directions. |
| `setProperty(id, path, value)` | Generic setter used by the inspector (recipe, quality, filters, control_behavior, …). |
| `setRecipe(ids, recipe, quality?)` | Validates against the machine's crafting categories. |
| `setModules(ids, insertPlan)` | Respects module slots and allowed effects. |
| `replace(ids, newName)` | Keeps compatible properties (for example belt → fast belt). Warns about dropped ones. |
| `upgrade(selection, mapping)` | Bulk replace using an upgrade-planner-style mapping. |
| `copy` / `cut` / `paste(at)` | Clipboard holds a sub-blueprint. Paste shows a ghost preview until the user confirms. See § Copy and paste. |

The inspector commands are implemented in `src/core/edit/properties.ts` and take the same `{ path, indexes, lookup }`:

- `setEntityProperty({ key, value, label? })` sets one top-level key on every selected entity (`undefined` removes it; an existing key keeps its position; no step when nothing changes). Edits to the same key of the same entities merge like typing. `entity_number`, `name` and `position` are owned by other commands and rejected.
- `setQuality({ quality, db })` writes `quality`, removing it for `normal`; warns about a quality the game data lacks.
- `setRecipe({ recipe, quality?, db })` writes `recipe` and `recipe_quality` (kept when not given, else `normal`, as the game always writes both); `undefined` removes both. It rejects types without a settable recipe (only `assembling-machine` and `rocket-silo` have one) and a recipe other than a fixed one, and warns when the machine's crafting categories do not include the recipe's.
- `setModules({ modules, db })` takes one entry per module slot (`null` for empty) and rewrites the insert plans of the type's module inventory (`MODULE_INVENTORY`: crafting machines 4, labs 3, mining drills 2, beacons 1): one plan per module and quality, stacks by slot. Plans for other inventories stay in place; the module plans take the place of the first one that held modules. It warns about more modules than slots and modules the machine or recipe forbids (the `invalid-module` rules of 06 § 6, shared through `moduleLimits`). It rejects types without module slots and 1.1 item maps.
- `replaceEntity({ path, index, entity })` is the Raw JSON edit (§ Inspector editing).
- `setControlBehavior({ values, label })` (`src/core/edit/circuit.ts`) sets keys of `control_behavior` (`undefined` removes one). It creates `control_behavior` when needed and removes it when it ends up empty, as the game omits it. Edits to the same keys of the same entities merge like typing.

Agent proposals (07 § Write tools) add two commands in `src/core/agent/ops.ts`: `applyAgentOps({ path, ops, db, lookup, label })` runs a list of agent ops through the commands above in one step, and `replaceItem({ path, item, label })` replaces the item at a book path with another (a `propose_import`). `replaceItem` is a state command: it drops the replaced item's sub-blueprint links, with a warning (11 § Instance).

`moveEntities`, `rotateEntities`, `mirrorEntities` and `deleteEntities` are implemented (`src/core/edit/entities.ts`). They take `{ path, indexes, lookup }`: the blueprint's book path, indexes into its `entities` (the canvas selection uses indexes), and the prototype lookup for sizes and types (the PrototypeDb, or the fallback size table). An index that no longer exists rejects the edit.

- **Move** rejects fractional offsets, and odd offsets when a rail-grid entity (rails, ramps, supports, train stops) is selected.
- **Delete** also removes the wires that touch the deleted entities, drops them from `schedules[].locomotives` (a schedule with no locomotive left is removed), and removes their `stock_connections` entries and the `front` / `back` references to them. A list that ends up empty (including `entities`) is removed, as the game omits empty lists. `entity_number`s are not renumbered; that happens on export (§ Export).
- After an edit that changes the number of entities (a delete, or undoing one), the store clears the selection, since it holds indexes. Moves, turns and mirrors keep it.

### Rotate and mirror

Implemented in `src/core/edit/entities.ts` and `src/core/prototypes/transform.ts`.

- **Positions** turn or mirror around the selection's footprint box (`entityFootprint`, shared with the canvas layout). A quarter turn keeps tiles on the grid only when the pivot's coordinates are both whole or both half. When the box centre mixes the two, the pivot moves half a tile: clockwise along x (+½ when x is whole, −½ when x is half), anticlockwise along y (−½ when x is whole, +½ when x is half). With that rule, a clockwise turn followed by an anticlockwise one, and four turns the same way, return every entity to where it started. A mirror line through the box centre always keeps the grid.
- **Rail grid:** with rails, ramps, supports or train stops selected, the pivot is a whole point with an even coordinate sum (rails lie on a 2×2 grid, and such a turn maps it onto itself), chosen so that anticlockwise undoes clockwise. A mirror line is whole; a half one moves to the even neighbour, so mirroring twice returns to the start.
- **Directions** turn by 4 per quarter turn and mirror as `−d` (horizontal) or `8 − d` (vertical). Then the game's form is written: straight and half-diagonal rails (ground and elevated) and rail supports use 0–7, since a half turn is the same piece; 1.1 `legacy-straight-rail` folds N/S and E/W the same way but keeps its four diagonals. North is written by leaving `direction` out. Entities that cannot rotate (DB `rotatable: false`, or a `NON_ROTATABLE_TYPES` type without game data) keep their direction and only move.
- **Mirror offsets,** confirmed against `elevated_rail_intersection.txt`, which is 4-fold symmetric. Turning it a quarter maps every rail, support and signal onto one of the same kind, and mirroring maps its rails and supports onto themselves (`tests/unit/edit-corpus.test.ts`). Curved rails (`a` and `b`, ground and elevated) and half-diagonal rails change hand, so their mirrored direction gets `+2`. Rail and chain signals move to the other side of the track and therefore guard the other way: `+8`. The same is assumed for train stops (they stand on the right of the track) and for `legacy-curved-rail` (`+2`, like 1.1's curves). These two are derived, not yet checked against the game.
- **`mirror` flag:** toggled (written as `true` or left out) on entities whose prototype mirrors (DB `mirroring`, 03 § Rotate and mirror fields). A mirrored entity is flipped across its own facing axis, so a horizontal mirror also turns `d → −d`, and a vertical one is a horizontal one plus a half turn (`8 − d`), as for any other entity.
- **Splitters** (and lane splitters) swap `input_priority` / `output_priority` between `left` and `right`.
- **Rolling stock** (anything with an `orientation`) turns by `±0.25` and mirrors as `1 − o` (horizontal) or `0.5 − o` (vertical), mod 1. It gets no `direction`.
- **Not handled yet:** blueprints the game refuses to flip (`allows_flipping`, runtime-only), and the power switch's left / right copper connectors on a mirror.
- **Measured** on the 16,937-entity Step 7 of the rocket book: moving one entity 5 ms, moving all 107 ms, rotating all 160 ms, mirroring all 134 ms, deleting one 10 ms (undo 43 ms). A drag commits one move on release, so this is fine.

### Place

Implemented in `src/core/edit/place.ts` (`placeEntity`, `placement`, `railGridOrigin`), `src/core/prototypes/palette.ts` and `src/core/analysis/collision.ts`.

- **`placeEntity({ path, name, point, direction, lookup, stroke? })`** adds one entity at the end of `entities` (creating the list when the blueprint has none), with `entity_number` one more than the largest in use, then `name`, `position` and `direction`, in the game's key order. `placement()` computes the same fields for the canvas ghost, so the ghost shows exactly what a click places.
- **Snapping:** the centre snaps to the tile grid for the entity's size turned to its direction (`snapCenter`). Rolling stock gets `orientation` (direction ÷ 16) and no `direction`. A direction the entity does not have is dropped (`canRotate`), and half-turn symmetric pieces write 0–7 (§ Rotate and mirror). North is written by leaving `direction` out.
- **Rail grid:** rail pieces, ramps, supports and train stops sit on one 2×2 grid per blueprint. Relative to its origin (the centre of a north–south straight rail), each piece type has a fixed cell offset of 0 or 1 per axis (`railGridOffset` in `prototypes/transform.ts`): straight rails 0 when cardinal and (1, 1) when diagonal; `curved-rail-b`, half-diagonals and train stops 0; `curved-rail-a`, ramps and cardinal supports (0, 1) for directions 0, 2, 8 and 10 and (1, 0) for 4, 6, 12 and 14; diagonal supports 0. The origin comes from the first rail piece in the blueprint, else from `position-relative-to-grid` with rails on odd world coordinates (origin (1, 1) plus the offset, mod 2). Read from the corpus: every rail blueprint puts all its pieces on one origin, and with absolute snapping that origin is the predicted one (`tests/unit/edit-corpus.test.ts`). This covers the train stop in `provider_station.txt`; the train stop and ramp offsets for other directions are derived, not yet checked in the game.
- **Overlaps:** a placement that collides with an entity still applies, with a warning ("transport-belt overlaps iron-chest."). The rules are those of the `overlap` validation (06 § 6), shared through `collisionsWith`: collision layers with game data, shrunk footprints without, and rails, rolling stock and non-cardinal entities left out. An unknown prototype is placed as a 1×1 marker with a warning.
- **Strokes:** placements made in one mouse press share a `stroke` id and merge into one undo step (the 1 s merge window applies between placements). Dragging lays a line: it places at each new snapped spot that neither overlaps an entity nor an entity of the same drag, as the game's drag building does; only the click that starts the press reports warnings.
- **Measured** on the 16,937-entity Step 7 of the rocket book (no game data): the ghost (placement and collision check against every entity) 0.27 ms per mouse move; one placement about 56 ms, most of it laying out the whole blueprint for the overlap check. If fast drags on huge blueprints stutter, check only the entities near the placement.

**Palette** (`paletteFromDb`, `paletteFallback`, `searchPalette`; UI in `src/renderer/panels/Palette.tsx`, under the book tree while a blueprint is shown):

- With game data it lists the items that place an entity (`place_result` in the DB) or a tile (§ Tiles), by item group (a tab, with the group icon) and subgroup (a row), each sorted by `order` then name, like the game's crafting menu. An entity placed by several items takes the first in order. Items with no known subgroup go to `other`. Hidden items (DB format 13: loaders, infinity chests, …) are left out of the tabs but found by search, marked "hidden". A tile item's entry carries the tile (`PaletteEntry.tile`): its own `place_as_tile` result, or else the first tile that names it in `placeable_by` (Space Age's frozen concrete also names the concrete item, so `placeable_by` alone would pick the wrong tile). Picking it takes the tile brush instead of the place tool.
- Without game data it lists every entity in the fallback size table, one tab per footprint category (Storage, Belts, …), as a list of names.
- **Search** matches every word of the query (hyphens count as spaces) against the display name, item name and entity name, case-insensitive. A name equal to the query comes first, then names that start with it, then the rest, each in palette order. Enter picks the first result.

### Wire commands

Implemented in `src/core/edit/wires.ts`. Wire ends are `{ entity, connector }`: an `entity_number` and a connector id (02 § Wires).

| Command | Notes |
| --- | --- |
| `connectWire({ path, a, b, db, lookup })` | Adds one wire. Checks the reach from prototype data and warns when out of reach. |
| `disconnectWire({ path, a, b })` | Removes the wire between two ends. |
| `removeWires({ path, entities, color? })` | Removes every wire (of one colour, or all) that touches the entities. |
| `connectPoles({ path, indexes, db, lookup })` | Copper wires between the selected electric poles. |

- **Connectors** come from the prototype's wire connection points (03 § Wire connection points, `wireConnectors`): red and green on 1 / 2, plus 3 / 4 on a combinator's output side; copper on 5, plus 6 on a power switch's right side. A prototype without points takes no wires. Without game data the type decides (poles, power switches and combinators as above) and every other entity takes red and green wires, since it cannot be told.
- **Which connector a click means** (`pickConnector`): the one of the wire's colour whose wire point is nearest the cursor, so a click on a combinator's input or output half, or a power switch's left or right side, picks that side.
- **Tuple order:** the lower `(entity_number, connector)` end comes first, `[a, ca, b, cb]`. Every wire in the corpus is written that way, including a combinator's input wired to its own output (`[n, 1, n, 3]`). New wires go at the end of `wires`. A blueprint without wires gets the key after `entities` (and `schedules`, when present) and before `tiles`, as in the corpus. A list that ends up empty is removed, as the game omits it.
- **`connectWire` rejects** ends of different colours, a connector the entity does not have, the same end twice, and a copper wire from an entity to itself (a power switch's two sides). A wire that exists already (either way round) changes nothing. A wire longer than the shorter reach of its two ends still connects, with a warning; the length and the reach are those of the `wire-out-of-reach` validation (06 § 6). Without game data there is no reach check.
- **`connectPoles`** joins the selected poles with the fewest and shortest copper wires: a minimum spanning forest over the pairs in reach of each other (centre distance, ties by `entity_number`), seeded with the blueprint's existing copper networks, so poles already joined (also through poles outside the selection) get no new wire and no triangles are made. Poles out of reach of every other selected pole stay unconnected. It warns when every selected pole is already connected, and rejects fewer than two poles or a missing game data (the reach comes from it). This is a deliberate editor rule, not the game's build-time auto-connect, which can also make triangles.
- **Not done:** auto-connecting a pole placed with the place tool, as the game does on building; the 1.1 limit of five copper wires per pole is not checked.

### Copy and paste

Implemented in `src/core/edit/clipboard.ts`; the UI is in `src/renderer/store/clipboard-actions.ts`.

- **The clipboard is the system clipboard,** holding a blueprint string (user decision, M5 step 6): Copy (`Ctrl+C`) and Cut (`Ctrl+X`) write the selection as a string, so it can be pasted into the game or another app too. `Ctrl+V` (or the Paste button) with a blueprint on the canvas takes a pasted single-blueprint string in hand (1.1 strings are migrated first); a book, a planner, a blueprint with neither entities nor tiles, or no blueprint on the canvas imports the string as a new document, as before. The Import dialog always opens a new document.
- **`copySelection(blueprint, indexes, lookup)`** builds the sub-blueprint: copies of the selected entities in blueprint order, numbered 1..n, keys in their order; the wires among them (renumbered, `wireTuple` order), their schedules (locomotives filtered; a schedule left without one is dropped) and stock connections (`front` / `back` to entities outside the copy dropped); `item` and the source's `version`. No icons, label, tiles or snapping settings. Positions move by whole tiles (by 2 with rail-grid entities, which keeps the rail grid) so the footprint's centre is near the origin. A corpus-wide test copies every blueprint whole and pastes it back to the same place, and gets the same entities, wires, schedules and stock connections.
- **`pasteEntities({ path, clip, offset, lookup })`** adds copies of the clipboard's entities after the blueprint's, moved by the whole-tile `offset`, numbered on from the largest `entity_number`, then appends the remapped wires, schedules and stock connections. A list the blueprint lacks is created where the game puts it (key order `icons, entities, schedules, stock_connections, wires, tiles, parameters, item, label, version`, read from the corpus). Tiles of a pasted string are pasted too and replace the tile at the same position. Overlapping entities still paste, with a warning ("3 entities overlap what is already there."), as do unknown prototypes. It rejects a fractional offset and an empty clipboard. Label: "Paste N entities" (or "Paste tiles").
- **`cutEntities`** is `deleteEntities` labelled "Cut N entities"; the UI writes the clipboard first and only deletes when that worked.
- **Ghost:** the clipboard in hand follows the cursor with its footprint's centre on it (`pasteOffset`; whole tiles, and with rails onto the target's rail grid: the offset is the difference of the two rail grid origins plus a multiple of 2). Each entity is drawn like the place tool's ghost, with sprites from the clipboard itself (so belts curve among the pasted belts), red where it would overlap (`pasteCollisions`, the place tool's collision rules through a spatial index; rerun only when the snapped offset changes). `R` / `Shift+R` turn and `F` / `G` mirror the clipboard in hand with the rotate and mirror rules (`rotateClip`, `mirrorClip`; tiles turn with it). A click pastes, and the clipboard stays in hand, as in the game; `Escape` or `V` drops it. The ghost is on the canvas as `data-paste` (`3@7,1 blocked 2`: entity count, offset, overlapping count), for tests. Wires are not drawn in the ghost yet.
- **Measured** on the 16,937-entity Step 7 of the rocket book (no game data): copying all of it 24 ms; the overlap check of a 200-entity clipboard 2.4 ms per offset change, of the whole of Step 7 pasted over itself 64 ms; pasting 200 entities 77 ms (most of it laying out the blueprint for the warning). The ghost draws every clipboard entity each frame; if a huge clipboard makes panning stutter, cull it to the view.
- **New blueprint from the selection** (`extractSelectionToBlueprint`): opens the selection's sub-blueprint as a new document with its own tab and undo history (user decision, M5 step 6). The source is not changed, so it is a store action rather than a command.

### Blueprint and book commands

`setLabel`, `setDescription`, `setIcons`, `setSnapping`, `setTiles` (§ Tiles; covers adding, removing and filling), `setParameters`; book: `addBlueprint`, `removeBlueprint`, `reorder`, `moveToBook`, `setActiveIndex`; `newBlueprint`, `newBook`, `extractSelectionToBlueprint` (implemented as a new document, § Copy and paste).

`setLabel({ path, text })` and `setDescription({ path, text })` are implemented (`src/core/edit/blueprint.ts`). They work on any item (blueprint, book or planner) by book path. Empty text removes the key, as the game omits an empty label; an existing key keeps its position, and a new one goes where the game writes it (below). Each merges per item, so typing is one undo step.

**Implemented (M5 plan step 8a; `src/core/edit/book.ts`):** `setIcons`, `setSnapping`, `addItem`, `removeItem`, `moveItem` (covers `reorder` and `moveToBook`) and `setActiveIndex`. `setParameters` is not done yet. Planner settings are in § Planners (step 8b).

- **Key order** (corpus survey of every item): a blueprint is `snap-to-grid`, `absolute-snapping`, `position-relative-to-grid`, `description`, `icons`, `entities`, …, `item`, `label`, `version`; a book is `blueprints`, `item`, `label`, `description`, `icons`, `active_index`, `version`; a planner is `settings`, `item`, `label`, `version`. A new key goes after the last key before it in that order; existing keys never move. Not in the corpus, so guessed: a blueprint's `description` next to the snapping keys, and a planner's `description` (put after `label`).
- **Icons:** `setIcons({ path, icons })` takes one signal or nothing per slot (4 slots) and writes `[{ signal, index }]` with 1-based indexes, items without `type` (02 § Version handling). Blueprints and books hold `icons` on the item, planners in `settings` (last there). An unchanged icon keeps its JSON; no icons removes the key.
- **Snapping** (blueprints only): `setSnapping({ path, grid, absolute, offset })`. No grid removes all three keys; relative snapping removes `absolute-snapping` and `position-relative-to-grid`; a zero offset removes the offset. `absolute-snapping` is written only as `true`. Grid sizes are at least 1.
- **Book slots** are written `{ <kind>: item, index }` (kind first, as in every corpus book), and the `blueprints` array is kept in index order: a new or moved slot goes before the first slot with a greater index. Books have no slot limit in 2.x (`inventory_size` is `dynamic`).
- `addItem({ path, index, kind, item })` needs an empty slot. New items are `{ item: 'blueprint', version }`, `{ blueprints: [], item: 'blueprint-book', active_index: 0, version }` (as `empty_book.txt`) and `{ settings: {}, item: '<planner>', version }`, with the root's `version`. An empty blueprint cannot be exported from the game, so the empty-blueprint shape is not confirmed; the game may refuse to import a book holding one until something is placed in it.
- `moveItem({ from, to, index })`: within its own book an item takes the target index and **swaps** with the item there (the game swaps a slot with the one in the cursor); into another book (or out to a parent) it needs an empty slot. A book cannot go into itself. A book's `active_index` follows the item it pointed at through a move or swap within that book; moving the active item to another book leaves the old `active_index` pointing at an empty slot, which the game and `defaultPath` treat as "none".
- `removeItem({ path })` removes a slot; the root cannot be removed.
- `addItem`, `removeItem` and `moveItem` are state commands: sub-blueprint links follow their blueprint, and go with a removed one (11 § Instance).
- `setActiveIndex({ path, index })` sets the slot the game opens the book on.

**Book tree UI** (`src/renderer/panels/BookTree.tsx`, `store/book-actions.ts`), shown when the root is a book: a toolbar with **+ New** (blueprint, book, deconstruction planner, upgrade planner, or *Paste string from clipboard*, which adds the string's item; 1.1 strings are migrated), **Duplicate**, **Move up / down** (index −1 / +1, swapping), **Make active** (★) and **Delete**. They act on the shown item: new items go into the shown book, or after the shown item in its book (the first free index after it). Rows can be dragged: dropped on the middle half of a book row, an item goes into that book (first free slot); dropped elsewhere on a row, it takes that row's slot (a swap in the same book, the first free slot from there in another book). The shown item follows its moves and the new item is shown after an add; a delete shows the parent book. The book's active slot has a ★ in the tree. With no entity selected, the inspector edits the shown item's **Icons** (4 signal pickers; read-only without game data, but icons can still be removed) and, for blueprints, its **Grid** (size, absolute snapping, offset).

### Tiles

**`setTiles({ path, cells, name, stroke? })`** (`src/core/edit/tiles.ts`) lays the tile `name` on every cell (a cell is a tile's top-left corner in whole tiles, as in `tiles[].position`), or removes the tiles there when `name` is null. A new tile is `{ position, name }`, the key order of every corpus tile; a tile already on the cell changes its `name` and keeps its other keys and its place in the list; new tiles are appended. A `tiles` list that ends up empty is removed, and a new one goes where the game writes it (after `wires`, before `item`). Cells already as asked change nothing (no undo step). It refuses fractional cells, an empty name and more than 100,000 cells (`MAX_TILES_PER_EDIT`, so a stray drag cannot hang the app). Edits with the same `stroke` merge into one undo step, labelled "Place tiles" / "Remove tiles"; a single edit says how many ("Place 4 tiles"). There is no collision check: the game lays tiles under entities too. Helpers: `tileBrush(point, size)` (the brush square; odd sizes centre on the cell under the point, even sizes on the nearest corner), `boxCells`, `tileRect(a, b)` and `mostUsedTile`.

**Tile brush** (`T`): the brush square follows the cursor (green; red while Shift removes), and a press lays the held tile on every cell it covers, continuing along the drag, sampled every half tile so fast drags leave no gaps. Shift at the press removes tiles instead. One press is one undo step. `+` / `=` and `-` grow and shrink the brush from 1 to 64 tiles a side (the game's range uses the same keys on the numpad). `Escape` or `V` drops it. The status bar names the tile and the size. `T` takes the last tile again, else the tile the blueprint uses most (which also works without game data), else, with game data, the first tile an item places; picking a tile item in the palette takes the brush with that tile. The brush is on the canvas as `data-tile-brush` (`3,0 1 paint`: left and top cell, size, mode), for tests. Not yet: a rectangle fill drag (`tileRect` is ready for it), and tile ghosts with the tile's sprite.

### Planners

The deconstruction and upgrade planners get form-based editors: filter lists and from/to mappings with icon pickers. No canvas.

**Implemented (M5 plan step 8b; `src/core/edit/planners.ts`, `src/renderer/panels/PlannerForms.tsx`).** One command, `setPlannerSettings({ path, values, label })`, sets or removes (`undefined`) keys of the planner's `settings`; the forms build each new value with pure helpers (`withSlot`, `withQualityFilter`, `withMapperTarget`, …), as the circuit forms do. It never merges undo steps: every edit is a pick or a click. With no entity selected, the inspector shows the planner's label, description, icons and then its **Filters** (deconstruction) or **Upgrades** form.

- **Key order** (corpus survey of 26 deconstruction and 43 upgrade planners): deconstruction `settings` are `entity_filters`, `entity_filter_mode`, `trees_and_rocks_only`, `tile_filter_mode`, `tile_selection_mode`, `tile_filters`, `icons`; upgrade `settings` are `mappers`, `icons`. New keys go in that place; existing keys never move. Not seen in the corpus, so guessed: `entity_filter_mode` next to `entity_filters`, and `tile_filters` next to `tile_filter_mode`.
- **Slot lists** (`entity_filters`, `tile_filters`, `mappers`) are `[{ …, index }]` with 0-based, sparse indexes, kept in index order with `index` last. The form shows slots 1-based, as the game counts them. A new entry goes into the first free index; removing the last entry removes the key. There is no slot limit in the 2.x prototypes.
- **Quality filters** on entity filters and mapper sources: `quality` + `comparator` (`=`, `≠`, `>`, `<`, `≥`, `≤`; the Unicode forms, as the game writes them). No `quality` means any quality, offered as "any quality". New entity filters and new mapper sources get `quality: 'normal', comparator: '='`, the form the game writes most in the corpus (96 of 130 entity filters, and 238 of 292 sources have a quality). A mapper destination writes `quality` only when it is not normal (the corpus never writes `normal` there), so no `quality` reads as normal. Not confirmed in the game: whether a destination without `quality` means normal or "keep the source's quality".
- **Deconstruction:** entity filter mode (Whitelist, or Blacklist = `entity_filter_mode: 1`), **Trees and rocks only** (`trees_and_rocks_only: true`, removed when off), the entity filters with a picker and a quality filter each, the tile selection mode (`tile_selection_mode`: Normal 0 (removed, the default), Always 1, Never 2, Only tiles 3), the tile filter mode (`tile_filter_mode: 1` for blacklist), and the tile filters (`{ name, index }`). The entity picker offers `PrototypeDb.filterEntities` (03 § Planner fields): buildings, trees, rocks, cliffs, ghosts, items on the ground and the depleted-drill proxy. The tile picker offers tiles an item places.
- **Upgrade:** each mapper is `{ from, to, index }`; a side is `{ type: 'entity' | 'item', name, … }`. The **From** picker offers entities with a `fast_replaceable_group` that an item places and that are not `not-upgradable`, and modules with the `empty-module-slot` item. The **To** picker offers, for an entity source, the entities of the same group and size (inserter → fast, bulk, stack, burner inserter, but not long-handed, which has its own group), and modules for a module source. A destination module gets a **limit** (`module_limit`; 0 or empty removes it). Clearing both sides removes the mapper. Changing a side's type drops the keys of the old type (`module_slots` for entities; `module_limit` and `module_filter` for items); otherwise every other key is kept. `module_slots` (explicit modules for an entity destination) and `module_filter` are kept but not editable yet; the form shows how many module slots are set.
- **Without game data** pickers are read-only (name and icon), and the add pickers are hidden. Modes, quality comparators and removal still work.
- **Test ids:** `planner-entity-mode`, `planner-trees-rocks`, `planner-entity-<index>[-name|-comparator|-quality|-remove]`, `planner-entity-add`, `planner-tile-selection`, `planner-tile-mode`, `planner-tile-<index>[-name|-remove]`, `planner-tile-add`, `planner-map-<index>[-from|-from-comparator|-from-quality|-to|-to-quality|-limit|-remove|-modules]`, `planner-map-add`.

## Tools (editor modes)

| Key | Tool |
| --- | --- |
| `V` | Select / move |
| `B` | Place from palette (palette searchable by name, grouped like the game's crafting menu) |
| `X` | Delete brush |
| `W` | Wire tool (red; `W` again for green, then copper) |
| `T` | Tile brush (§ Tiles) |
| `R` / `Shift+R` | Rotate |
| `F` / `G` | Mirror horizontal / vertical (when something is selected) |
| `Ctrl+Z` / `Ctrl+Y` (or `Ctrl+Shift+Z`) | Undo / redo |
| `Ctrl+C/X/V` | Copy / cut / paste |
| `Ctrl+Shift+V` | Replace from string, on a library blueprint ([10 § Updating the base](10-variants.md#updating-the-base)) |
| `Q` | Pipette (pick the hovered entity's type into the place tool) |

Shortcuts SHOULD follow the game's defaults wherever there is an equivalent.

**Implemented so far (M5 plan steps 2, 3, 5 and 6):** select (click, Shift / Ctrl, box; 04 § Interaction), drag to move, and `R` / `Shift+R`, `F` / `G` and `Delete` (also `Backspace`) on the selection, plus toolbar buttons for rotate, both mirrors and delete. `F` fits the view when nothing is selected. `Ctrl+C` / `Ctrl+X` / `Ctrl+V` and the Copy, Cut, Paste and New blueprint buttons (§ Copy and paste). The selection shortcuts are ignored in text fields and dialogs.

The **wire tool** (`W`) holds a red wire; `W` again switches to green, then copper, and the toolbar has one button per colour. The first click on an entity picks the wire's first end (`pickConnector`), and the wire in hand then follows the cursor from it, snapping to the hovered entity's connector, which gets a ring. The next click on another entity connects the two, or disconnects them when they are already wired, and keeps the wire in hand from that second end, so a chain is wired click by click, as in the game. Clicking the first end again, or empty space, lets go of it. A wire longer than the reach is drawn faded with a red ring at its end, and connecting it warns. `Shift`+click removes the entity's wires of the held colour. `Escape` first lets go of the first end, then drops the tool; `V` drops it too. Picking a palette entry or `Q` switches to the place tool. A click on an entity without a connector of the colour shows a message. The wire in hand is on the canvas as `data-wire-draft` (`red 6/3>7/1`: colour, first end, target end, `-` for none), for tests. **Connect poles** in the toolbar runs `connectPoles` on the selection (with game data and at least two entities selected).

The **place tool** (§ Place) starts when a palette entry is picked. `B` focuses the palette search. The ghost follows the cursor, green when free and red when it overlaps, with the entity's sprites at reduced opacity (its icon or a category-coloured footprint without game data). While the tool is held, `R` / `Shift+R` turn the ghost instead of the selection, and the direction is kept for the next pick. A left click places, and dragging lays a line. Middle or right drag still pans. `Escape` or `V` drops the tool. `Q` picks the hovered entity's type and direction into the tool, and `Q` over empty space drops it, as in the game. The status bar names the held entity. Not yet: placing with `props` (recipe, quality), placing curved or elevated rails (they have no palette item; the game builds them with the rail planner), and quality in the ghost.

## Inspector editing

The inspector shows forms for the selected entity's known properties, by prototype type: recipe picker, quality, module slots, inserter filters and stack size, chest bar and filters, combinator conditions, train stop name and limit, splitter priorities, and so on. A "Raw JSON" tab allows editing with schema validation and preserves unknown keys.

With no entity selected, the inspector shows the active item (blueprint, book or planner). Its label and description are edited in place: click the rich-text value to get the raw text, then Enter commits (Ctrl+Enter for the description), Escape cancels, and leaving the field commits.

**Implemented (M5 plan step 4a; `src/renderer/panels/EntityForms.tsx`):**

| Type | Form | Keys written |
| --- | --- | --- |
| every entity | Quality | `quality` (removed for normal) |
| `assembling-machine` | Recipe (only recipes of the machine's crafting categories), recipe quality | `recipe`, `recipe_quality` |
| module receivers (`MODULE_INVENTORY`) | One picker and quality per module slot (only modules the machine and recipe allow) | `items` |
| `inserter` | Stack size; Use filters; whitelist / blacklist; one item filter and quality per `filter_count` slot | `override_stack_size`, `use_filters`, `filter_mode`, `filters` |
| `splitter`, `lane-splitter` | Input and output priority (none / left / right); item filter and quality | `input_priority`, `output_priority`, `filter` |
| `container`, `logistic-container` | Slot limit (empty = none), with the prototype's `inventory_size` as maximum | `bar` |
| `train-stop` | Station name (rich text), train limit, priority (0–255, default 50) | `station`, `manual_trains_limit`, `priority` |

- **Defaults are omitted**, as the game does: an empty field, "None", whitelist mode, unticked Use filters and normal quality remove the key. New filters are written as the corpus shows them: `{ index, name, quality: 'normal', comparator: '=' }`. A changed filter keeps its comparator.
- **Several entities of one prototype** selected together get the same forms ("Settings (all N)"), showing the first one's values; each edit applies to all of them as one undo step. A mixed selection only lists the counts.
- **Without game data,** quality, recipe and item names are shown read-only (the pickers need the DB's lists); plain fields (numbers, priorities, station name, filter switches) still work. Furnaces pick their recipe in the game, so they get no recipe form; a fixed recipe (rocket silo) is shown read-only.
- **Raw JSON:** Edit opens the entity JSON as text; Apply (Ctrl+Enter) parses it, checks it with the entity schema and replaces the entity, keeping every key as typed. Invalid JSON or schema errors are shown under the field and change nothing. The `entity_number` cannot change there, since wires refer to it.
- Pickers search by display and internal name (the palette's search rules) and list choices in crafting-menu order: item group, subgroup, then `order` (recipes by their main product). Enter picks the first match, Escape closes.
- The canvas shortcuts ignore keys typed in a `select` as well as in text fields.
- **Not confirmed in the corpus yet:** the train stop keys `manual_trains_limit` and `priority` (they follow the game's runtime names). Confirm them with a train stop exported from the game.
**Implemented (M5 plan step 4b; `src/renderer/panels/CircuitForms.tsx`):** a "Circuit network" section under the settings.

| Type | Form | Keys written (in `control_behavior`) |
| --- | --- | --- |
| types in the table below | Switches; the conditions a switch turns on; the signals a switched-on reading or setting uses | per type |
| `decider-combinator` | Conditions (signal, comparator, second signal or constant), joined with AND / OR; outputs and else outputs (signal, input count or a constant); add and remove each | `decider_conditions` |
| `arithmetic-combinator` | Two inputs (signal or constant), operation, output signal | `arithmetic_conditions` |
| `constant-combinator` | On; sections (switch, remove, add), each with signals, their quality and count | `is_on`, `sections` |

- **Which settings each type has** comes from the `*BlueprintControlBehavior` concepts of 2.1's `runtime-api.json`, which name every `control_behavior` key and its default. They are transcribed by hand into `src/core/edit/circuit-forms.ts` (`circuitForm(type)`): the generic on/off types (inserters, belts, loaders, lamps, pumps, offshore pumps, power switches, mining drills, train stops, crafting machines, boilers, turrets, asteroid collectors, agricultural towers) get Enable/disable (`circuit_enabled` + `circuit_condition`) and Connect to logistic network (`connect_to_logistic_network` + `logistic_condition`); logistic chests use `circuit_condition_enabled`; rail signals `circuit_close_signal`; walls (gates) `circuit_open_gate`; splitters `set_input_side` / `set_output_side` with left and right conditions; speakers always have their condition; turrets and agricultural towers have extra conditions. Readings and settings (`read_contents`, `set_requests`, `read_stopped_train`, …) are switches, with their signals under them.
- **Defaults:** a switch at its default value removes its key (`read_contents` defaults to true on chests, `send_to_train` on train stops, `read_charge` on accumulators, `is_on` on constant combinators, `active` on sections). Switching on a reading fills each of its signals that is not set with the prototype's `default_<key>` signal (DB format 15), as the game does: `signal-T` for a train stop's stopped train, `signal-E` for empty slots.
- **Shapes as the game writes them** (checked against the corpus): signals have no `type` for items and no `quality` for normal; conditions are `first_signal`, `second_signal` or `constant`, `comparator`, with the Unicode comparators `≥ ≤ ≠` (ASCII ones in imported strings are shown as those). Choosing a second signal drops the constant; going back to a constant writes 0. New decider conditions are `{ constant: 0, comparator: '<' }`, later ones with an explicit `compare_type: 'and'` (an absent `compare_type` reads as `or`). Outputs switched to a constant write `copy_count_from_input: false` (and `constant`, default 1). New section filters are `{ index, type, name, quality: 'normal', comparator: '=', count: 1 }` with the next free index; new sections get the next free section index. New keys go where the game puts them; existing keys keep their place.
- **Signal pickers** list items, fluids and virtual signals in the game's menu order (fluids in their item group's tab, virtual signals under Signals), without hidden ones. Without game data, signals are shown read-only; switches, comparators, constants, operations and sections still work.
- **Left to the Raw JSON tab for now:** enum settings (belt and inserter read modes, roboport and rocket silo read modes, storage tank mode, lamp colour mode and colour signals, radar), wire network selections (`*_networks`), speaker parameters and lab research conditions.

**Implemented (M5 plan step 4c):** logistic requests, display panels, the selector combinator, and wagon and infinity settings. Shapes come from `runtime-api.json` (`BlueprintLogisticSections`, `LogisticSection`, `BlueprintLogisticFilter`, `DisplayPanelMessageDefinition`, `SelectorCombinatorParameters`, `BlueprintInventoryWithFilters`, `BlueprintInfinityInventorySettings`, `InfinityPipeFilter`) and, where the corpus has them, from real exports.

| Type | Form | Keys written |
| --- | --- | --- |
| requester and buffer chests (`logistic_mode`, DB format 16), `roboport`, `space-platform-hub`, `cargo-landing-pad`, `spider-vehicle` | "Logistic requests": sections (switch, group name, multiplier, remove, add), each with items, their quality, minimum and maximum; on hubs the planet each request imports from. Requester chests: Request from buffer chests; all but roboports: Trash unrequested | `request_filters` |
| `constant-combinator` | Sections also get a group name and a multiplier (the same editor) | `control_behavior.sections` |
| `display-panel` | Icon, text, Always show in alt mode, Show in chart; under Circuit network, messages (icon, text, condition; add and remove) | `icon`, `text`, `always_show`, `show_in_chart`, `control_behavior.parameters` |
| `selector-combinator` | Mode, then that mode's settings: sort and index (signal or constant), count signal, random interval, quality filter, quality source (fixed or signal) and output, highest or lowest quality, time signals | `control_behavior` (flat) |
| `cargo-wagon`, `infinity-cargo-wagon` | Slot limit (with `inventory_size`); slot filters with item and quality, added at the first free slot | `inventory` |
| `infinity-container`, `infinity-cargo-wagon` | Remove unfiltered items; filters with item, quality, mode (at least / at most / exactly) and count | `infinity_settings` |
| `infinity-pipe` | Fluid, mode (also add / remove), fill in %, temperature (empty = the fluid's default) | `infinity_settings` |

- **Requests as the game writes them** (corpus: `2.4GW_nuclear.txt`, `space_science_platform.txt`): `request_filters: { sections: [{ index, filters?, group?, multiplier?, active? }], request_from_buffers?, trash_not_requested? }`, filters `{ index, name, quality: 'normal', comparator: '=', count, import_from: 'nauvis' }`. A new request asks for one stack of the item (DB `stackSize`, else 1) and imports from `nauvis` when the game data has it. A maximum goes after `count` as `max_count` (empty = no maximum, the key is removed). The switches are written only when on. `request_filters` with no sections and no switch is removed. Storage chests (one filter) and active / passive provider chests get no request form; without game data a logistic chest's mode is unknown, so neither does it.
- **Sections:** an empty group name and a multiplier of 1 remove their keys. The group name is rich text, edited like the label.
- **Display panels:** a new message is `{ condition: { constant: 0, comparator: '<' } }`; an empty text and a cleared icon remove their keys; an empty message list removes `parameters`. Keys go in the order `condition`, `icon`, `text` (`provider_station.txt`).
- **Selector combinator:** `control_behavior` is the flat `SelectorCombinatorParameters`. Choosing a mode writes `operation`; the keys of other modes are kept (they do nothing). Defaults remove their keys: `select_max` and `select_highest_quality` true, `index_constant` and `random_update_interval` 0, `select_quality_from_signal` false, normal `quality_source_static`. `quality_source_signal` and `quality_destination_signal` are written without quality (`SignalIDBase`).
- **Wagon inventory:** filters are `{ index, name, quality: 'normal', comparator: '=' }` (as inserter filters), then `bar`. An inventory with neither is written as `null`, as the game writes it for an unfiltered wagon (`train_with_schedule.txt`).
- **Infinity settings:** chest filters are `{ name, quality?, count, mode, index }` (quality only when not normal), new ones with one stack and `at-least`; `remove_unfiltered_items` only when on; nothing left removes `infinity_settings`. A pipe's setting starts as `{ name, percentage: 1, mode: 'at-least' }` and is removed with its fluid.
- **Not yet confirmed in the game** (not in the corpus; ask for an export): the selector combinator's key order and whether it writes `operation: 'select'`; infinity chest and pipe key order and defaults; `max_count` and the requests' switch order; the new message's default condition; wagon filters with `bar`.

## Export

- `Export` encodes the whole envelope (the full book, not only the active blueprint) and copies it to the clipboard. `Export active blueprint only` is also available.
- Before export, renumber `entity_number` values to be dense (1..n) and remap `wires`, `schedules[].locomotives` and `stock_connections` (`stock`, `front`, `back`) to match (`prepareExport` in `src/core/edit/export.ts`):
  - A blueprint is renumbered only when its entities are not already numbered 1..n **in array order** (for example after a delete). The new numbers follow the **array order**, not position. The game itself numbers 1..n in array order, but that order is its own: in the corpus (196 blueprints), only 7 are sorted by y then x. Sorting by position would change every unedited blueprint on export and break the lossless round-trip (02), and one delete would reorder the whole blueprint. So an unedited import exports exactly as it came in, and an edited one changes as little as possible. (The spec first said "by y, then x"; changed in M5 step 7 with the user's agreement.)
  - Wires are rewritten with the lower `(entity, connector)` end first, as the game writes them (§ Wire commands). A reference to a number that no entity has is dropped, because after renumbering it would point at a different entity. A schedule with no locomotive left, and a list left empty, are removed. Every other key stays where it was.
  - Renumbering changes only the exported string, never the open document or its undo history. Selected-item exports follow the same rules.
- Keep the original `version` unless the blueprint was migrated (migration stamps 2.0.0.0, 02 § Version handling) or the user ticks **Stamp game version** in the Export dialog. The option is shown only when an install is detected. It writes the install's version from `base/info.json` (`major.minor.patch`, build 0) on every item of the exported string. An item from the same `major.minor.patch` keeps its own build part, since `info.json` has none: the game's 2.1.25 exports carry build 10.
