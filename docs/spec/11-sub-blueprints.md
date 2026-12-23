# 11 — Sub-blueprints

A blueprint can contain other library blueprints as **sub-blueprints**. Drop a library blueprint (or one of its variants, [10](10-variants.md)) onto a larger blueprint and it is placed there as an **instance**. The editor remembers where each instance came from. When the source changes, every blueprint that uses it can be updated, and that carries on up the chain: an unloader inside a station inside a train grid.

Example: a train grid holds 6 "Iron unloader", 4 "Copper unloader" and 2 "Coal loader" instances. The first two are variants of one unloader base, and the third is a variant of a loader base. Fixing the unloader base and saving it offers to update the grid. The 10 unloaders are rebuilt with the fix, and each keeps its own variant's values.

Decided by the user on 2026-12-07 ([00](00-overview.md#decisions-formerly-open-questions)):

- **Instances are locked.** Their entities cannot be edited inside the parent. An instance moves, turns, mirrors, swaps variant and is deleted as a unit. Wires between its entities and the parent's own entities are allowed. **Detach** turns an instance into ordinary entities.
- **Saving a source asks before updating its users.** It lists every blueprint that uses the source, directly or through other sub-blueprints, all ticked, with a diff preview. One click updates and saves them in order. A user that is skipped shows an "out of date" bar when opened.
- **A source can be a blueprint entry or a variant entry.** One parent can hold instances of several variants of the same base, and of the base itself.

Decided by the user on 2026-12-08 (build step 7), changing § Parameters:

- **Placeholders are not renumbered.** An instance's `parameter-1` is the parent's `parameter-1`, so instances that use one placeholder share one parameter, and the game asks for it once. A variant that renames the placeholder (10 § Resolving step 2) is how an instance gets a parameter of its own.
- **The parent inherits the source's parameters**: its id entries and its number entries, named parameters and formulas alike, with their names and formula variables as the source (or its variant) has them, without the source's title in front. The game works the formulas out when the parent is placed; the editor no longer writes computed values into the slots.

Decided by the user on 2026-12-13 (build step 8):

- **One instance can have parameters of its own** (§ Own parameters), without a variant: an item for a placeholder, a value, a formula, a name or a variable.
- **Formulas that read a filled-in placeholder are worked out** by the editor in an instance with own parameters, since in the parent they would read the parent's parameter. Instances without own parameters, of variants too, keep the decision above.
- **A changed number parameter gets an entry of its own** in the parent, apart from the one other instances share.

Decided by the user on 2026-12-14 (build step 9):

- **Ingredients and products of a filled-in parameter are worked out** by the editor in an instance with own parameters, for the same reason as its formulas: the parent has no such parameter for them to depend on. One the recipe has no ingredient for stays a parameter, with a warning.

**Status:** built (build steps 1–9): the core (`src/core/subbp/`: the instance types and links file schema, materialising, placing, parameters and formulas, the hash, updating, locking, the use graph with update order, and outline boxes; `src/core/edit/subbp.ts`: the commands), the links file with `uses` and cycle refusal in the library, placing from the Library panel with outlines, instance selection, the instance inspector (swap, update, detach, relink) and the Contents group (`src/renderer/store/subbp.ts`), out-of-date checks with the bar and Show changes, and propagation on save (`store/subbp-propagate.ts`). § Not yet lists what is left.

## Principles

- **The parent is always a complete blueprint.** An instance's entities are real entities in the parent (**materialised**), so the parent exports, analyses and simulates like any blueprint, and the game needs nothing special. Sub-blueprint links are stored next to the string in the library, never in it (02 § Round-trip guarantee).
- **Links are part of the edit state** (10 § Edit state: `links.instances`). Placing, moving, updating and detaching are commands (05), undoable with the rest of the document's history.
- **The source decides an instance's contents.** An update replaces them with the source's, so it is always clean. Only the placement, and the wires to outside entities, belong to the parent.
- **Pure core.** Materialising, placing, updating and the lock checks live in `src/core/subbp/`. They take the source blueprints as input. Reading library files is the renderer's job, through the library bridge (08).
- **No cycles.** A blueprint cannot contain itself, directly or through other sub-blueprints or variants.
- **Degrade gracefully.** Everything works without game data, except the overlap check, which falls back to the size table as everywhere else.

## Instance

```ts
interface Instance {
  id: string                      // random, unique in the parent
  source: string                  // the library entry id of a blueprint or a variant
  title: string                   // the source's title when last synced, shown when the source is missing
  placement: Placement            // source coordinates → parent coordinates
  members: Member[]               // the parent entities that belong to it
  shared?: { src: number; entity: number }[]   // source entities left out for another instance's member at their spot (05 § Replacing)
  tiles: { x: number; y: number }[]   // the parent tile cells it placed
  parameters: { from: string; to: string }[]   // placeholder renumbering from before build step 7; empty in new records (§ Parameters)
  entries?: string[]              // the parent entries it holds, by entryKey (§ Parameters)
  hash: string                    // sourceHash of the source when last synced (§ Out of date)
  overrides?: {                   // its own parameters (§ Own parameters), as in a variant definition (10)
    values: ParameterValue[]; names?: ParameterName[]; variables?: ParameterVariable[]; formulas?: ParameterFormula[]; relations?: ParameterRelation[]
  }
  own?: { key: ParameterKey; type: 'number'; name?: string; variable?: string; number?: number }[]   // the entries picked for them
}

interface Placement {
  turns: 0 | 1 | 2 | 3            // quarter turns clockwise
  mirror: boolean                 // horizontal mirror, applied before the turns
  offset: { x: number; y: number }   // whole tiles, added after the mirror and the turns
}

interface Member {
  entity: number                  // the parent's entity_number
  src: number                     // the source's entity_number when last synced
  name: string                    // the source entity's name and position when last synced, to match it on update
  at: { x: number; y: number }
}
```

- A parent's instances are one list, `DocumentLinks.instances`: a document is one blueprint (08 § Folders and books). It is absent when there are none. `replaceItem` (Replace from string, an accepted `propose_import`) re-finds a replaced blueprint's instances in the new one (§ Replacing the parent) and drops the links of the rest, saying so ("Removed 2 sub-blueprint links; the new blueprint has no link to them.").
- The mirror and the turns are around the source's origin, so a placement means the same for every version of a source (an update re-places with it, § Updating an instance). The paste transforms (`mirrorClip`, `rotateClip`) turn around the clip's centre; `orient` moves their result back by the whole tiles between the two pivots (`orientPoint` gives where a source point goes).
- Members are found by `entity_number`, which the document never renumbers (05 § Export renumbers only the exported string).
- An entity belongs to at most one instance. Nested sub-blueprints are already materialised in their source, so to the parent they are just entities of the outer instance.

## Materialising

`materialise({ title, blueprint, variant? }, db?) → { blueprint, parameters, hash, warnings }` turns a source into what the parent gets. It does not depend on the parent:

1. A variant source is resolved first (`resolveVariant`, 10 § Resolving).
2. The hash is taken (§ Out of date).
3. The source's `entities`, `wires`, `schedules`, `stock_connections` and `tiles` are kept, with `item` and `version`. Its `label`, `description`, `icons` and snapping settings are not copied into the parent.
4. `parameters` are the entries the parent's list gets (§ Parameters), exactly as the resolved source has them.

`place(draft, { path, materialised, placement, lookup, db?, locked?, id, source, title, otherEntries? }) → { instance, warnings }` adds the result to the blueprint at `path` of an envelope draft, like `pasteEntities` (05 § Copy and paste): mirror and turn (`orient`), move by `offset`, replace the entities it lands on (05 § Replacing: the parent's own entities are replaced; a member of another instance is kept, the new entity there is left out of the instance, and its wires go to the member), number new entities on from the parent's largest, remap the wires, schedules and stock connections, write the tiles, and merge the entries into the parent's list (§ Parameters). It returns the instance record (members in source order, without the entities left out, the parent tile cells, the entries it holds and the hash). An instance's own snapping does not apply inside the parent. With rail-grid entities the offset must land the source's rail grid on the parent's (as `pasteOffset` does, 05 § Place), or the placement is refused ("That would put the rails off the rail grid."); an offset that is not whole tiles is refused too. An empty source is refused ("Nothing to paste.").

## Parameters

An instance's placeholders and entries are the parent's (decided by the user on 2026-12-08, build step 7; before, placeholders were renumbered to free ones of the parent, entries were prefixed with the source's title, number entries were not copied, and the editor wrote computed formula values into the slots):

- **Placeholders keep their names.** `parameter-0` in an instance is the parent's `parameter-0`: instances that use it, and the parent's own settings, share one parameter, and the game asks for it once. To give an instance a parameter of its own, place a variant that renames the placeholder (10 § Resolving step 2).
- **Entries the parent gets** (`materialise`): every id entry whose `id` is a placeholder, and every number entry (asked, `not-parametrised` and dependent alike), as the resolved source has them: name, `variable`, `formula`, `dependent`, `quality-condition` and the dependency (`ingredient-of` or another kind, 10 § Dependencies) included, without the source's title. Id entries that name a real signal (filled in by a variant, or `signal-P` in `provider_station.txt`) are not copied: their values are in the entities. The exception, since 2026-12-14, is one that a copied entry depends on (`'ingredient-of': 'electronic-circuit'` when a variant fills in the recipe): it comes along, unticked, as in the variant's own export; without it the dependency pointed at nothing in the parent and was lost.
- **Formulas stay formulas.** The slots keep the source's literals and the game works the formulas out when the parent is placed, so a parent of several stations computes each one's amounts from its own item. A formula reads `pN` (the parameter whose placeholder is `parameter-N`) and other entries by `variable`, and both now read the parent's. So a formula that reads a placeholder the variant filled in gets a warning: in the parent it reads the parent's `parameter-N` ("Iron: Stack reads parameter-0, which it fills in; in the parent the game reads the parent's parameter-0."). And two sources whose formulas use one variable name for different things need a variant that renames it (10 § Renaming); otherwise the parent keeps one of them, with the warning below.
- **One entry per key** (`mergeEntries`, `entryKey` in `parameters.ts`): an id entry is keyed by its placeholder, a number entry by its `variable`, else its name, else its value. An entry the parent already has is not added again: two instances of one source share their entries. When the parent's entry with that key differs from a number entry the instance brings, the parent's is kept, with a warning ("Requester: the parent already has Stack Size with other values; the parent's is kept."). Id entries share a placeholder without a warning, whatever their names, unless they depend on different things (since 2026-12-14; before, the instance's dependency was dropped without a word): "Maker: parameter-1 is ingredient of parameter-0, but independent in the parent; the parent's is kept. Another placeholder keeps them apart."
- **The order of the list** decides what the game fills in (10 § Background), so a merge that changes the list also orders it: entries that depend on the same one take their source's order when the updated instances hold all of them (`siblingsInOrder`), and an entry goes below what it depends on or what its formula reads (`inOrder`; entries already in order keep their places, entries that depend on the same one keep their order among each other, and entries that read each other do not hold each other). When other entries of the parent, or an ingredient the instance filled in itself, still put one in another place among those of the recipe, there is a warning ("… not in the same place in the parent's list, so the game fills in another one than in the source.").
- **Who holds an entry.** `Instance.entries` lists the keys of the entries an instance brought or shares with other instances, but never one that was the parent's own when it was placed or updated (an entry no instance held). On update, an entry the updated instances hold and no other instance holds takes the source's new contents, and goes when no instance needs it any more. The parent's own entries, and those other instances hold, are never changed or removed by an update. A record from before build step 7 (no `entries`) holds the id entries of its renumbering targets (`instanceEntryKeys`), so its first update moves its members back to the source's placeholders and removes the old "Unloader: Provide" entries.
- Numbers are matched by value in the game (10 § Background). Instances placed from one source share their literals, and so share their number parameters; variants that should differ need their own literals (10 § Resolving step 4).
- **Deleting** instances (`transformInstances` with `delete`) removes, in the same command, the entries only they held (`dropEntries`): not the parent's own, not those another instance holds, and not those the parent still uses. An id entry is still used while its placeholder is in the parent's settings (a plain copy of a member), a kept entry's formula reads it (`pN_s`) or a kept entry depends on it (`ingredient-of`, …); one that names a real signal only in that last case; a number entry while a kept entry's formula reads its `variable`. An entry kept that way keeps what it reads in turn (worked out until nothing more is kept), and a formula the parser cannot read (`min(ts,100)`) keeps every name it mentions. A number entry without a variable is matched by value in the game, so it goes. A list that ends up empty is removed. **Detaching** keeps the entries: the entities stay and still use them, so they become the parent's own (decided 2026-12-09: removing them would leave the entities' placeholders without a parameter). Instances that shared them stop holding them, so a later update or delete of those instances leaves them alone.
- `computeDependents` (`formula.ts` and `parameters.ts`) still works formulas out with game data, for a variant's **Use N** (10 § Editing a variant). The formula reads `+ - * / ( )`, numbers and variables (10 § Background): `pN_s` is the stack size of the item the id parameter with placeholder `parameter-N` names (once a variant fills it in, it has no placeholder left, and the id parameter at position N of the list is read instead), `pN_i1` … `pN_i6` the amount of ingredient 1–6 of the recipe it names, and a name another number entry's `variable`. The result is rounded toward zero. Without game data, with an unknown variable, with `pN_t` or `pN_r`, or a formula that depends on an unset placeholder or on itself, it gives no value.

## Own parameters

An instance can change its source's parameters for itself (`Instance.overrides`; asked by the user on 2026-12-13). Its inspector shows the rows of a variant's Parameters section (10 § Editing a variant) over the source: an item for a placeholder (or another placeholder), a number, a formula, a name, a formula variable, what an id parameter depends on, and the settings values that are no parameter. What it does not set follows the source. `applyOverrides` in `src/core/subbp/overrides.ts` works out what the instance gets:

1. **Resolve.** The changes are resolved against the resolved source (after its variant) as a variant's are against its base (10 § Resolving), with the same matching. So an update, a swap to another variant, a relink, a propagation and a re-add after Replace from string all keep them: they go through `syncInstances`, which applies them. A change whose parameter is gone is kept, skipped and reported ("Station: Max Trains (was 3, set to 5) is no longer in the source.").
2. **Work out ingredients and products** (`fillRelated`, build step 9). An id parameter that depends on one the instance, or its source's variant, filled in gets the ingredient or product in its place, from game data: the first entry in the list that is an ingredient of the recipe gets its first ingredient, the second its second, and an ingredient's own ingredients follow. A parameter is worked out after the one it depends on, also when the source has that one below it. An item or fluid stands for the recipe with its name. A quality set on the parameter is kept. Its entry does not go to the parent, and formulas read it as any filled-in one (step 3). One the instance fills in itself keeps that, and counts. One the recipe has no ingredient for becomes an independent parameter, since alone with the recipe it would get its first ingredient: "Maker: parameter-3 and parameter-4 stay parameters; electronic-circuit has no other ingredient." Without game data, or with an unknown recipe, they all keep their dependency, with a warning. An instance without own parameters, of a variant too, works nothing out, as for formulas.
3. **Work out formulas** (`workOut`). A formula that reads a placeholder the instance, or its source's variant, filled in gets the number in its place (`p0_s` is 100 for iron plate, from game data). When the source has no `parameter-N`, `pN` is the id parameter at position N, as in `computeDependents`, also when that one has another placeholder: a station whose only item is `parameter-1` but whose formula says `p0_s` is worked out from that item. A formula that then reads nothing more becomes its value: it is written into the settings, its entry does not go to the parent, and formulas that read its variable use it in turn. One that also reads what the game asks for, or what the editor cannot work out (`pN_t`, `pN_r`), stays a formula with the known numbers filled in (`100*max`, `100+p0_t`); one with nothing to fill in stays as it is. A formula that still reads a filled-in placeholder gets the warning of § Parameters. Formulas stay formulas too when their entries share one literal in the source (compared as numbers) but would get different values, with a warning: their settings cannot be told apart. A value the instance sets on such a parameter wins. Without game data nothing is worked out; when formulas then get the warning of § Parameters, "load game data and update it to work its formulas out" follows those warnings. Game data is read at each update; other game data does not make an instance out of date.
4. **Separate entries** (`Instance.own`). A number entry that differs from the source's gets an entry of its own: a free name (`Max Trains 2`) and variable (`stack_2`), unless the instance sets them. That goes for the changed ones, those whose formula reads one of them (it then reads `stack_2`), and those that share a changed literal. A dependent one also gets a free literal, the first unused number after the source's, because the game finds the settings by value. This is done for every changed entry, not only where another instance already has it, so that an instance placed later does not clash either. The literal is also none that an instance in the same update sets or works out, and none that a source in it uses; all of those, and what was picked before for the instances in the update, are reserved before anything is picked, so a pick never equals one of them, whatever the order of the instances. Which instance gets which free literal does follow their order. A picked name or variable too long for the record is cut short before its number. What was picked is kept in the record, so an update picks the same, unless a source or an instance in the update, or another parameter of the parent, has started using it. A pasted copy's settings do not count: they share the parameter.
5. **Placeholders are shared as before:** an instance that renames `parameter-0` to `parameter-1` shares the parent's `parameter-1`.

The warnings of 10 § Warnings are given for the instance's own changes too. Those about equal numbers compare with the numbers the instance gets: a parameter that was worked out no longer counts with its source's literal.

A number the instance sets or that was worked out, equal to another parameter's value in the parent as it is after the update, gets a warning: "Station: Stack is 100, the same as Base Priority; the game will change them together."

`hash` stays the source's own, so own parameters never make an instance out of date. Changing them rebuilds the instance from its source, which also brings in the source's changes when it was out of date (the inspector says so). Each change is one undo step, with a variant command's label ("Set Max Trains"). **Detach** keeps the entities and entries as they are and forgets the changes.

A value set on a dependent parameter whose formula stays a formula is a starting literal, as in a variant: the game computes it again. To fix such a value, set the formula to a number.

## Updating an instance

`syncInstances({ path, updates, sources, lookup, db?, swap? })` brings instances up to date. `updates` lists the instances (`{ id, source }`: the source each gets, its own or another), and `sources` holds each source materialised once (`{ title, materialised }` by entry id), so 100 instances of one source cost one materialise. It is one command (one undo step, "Update sub-blueprint(s)"), and is also used to swap an instance to another source or relink it (`swap: true`, "Swap to Copper unloader"). `db` only tells which connectors an entity has (external wires below). The core is `syncInstancesIn` in `src/core/subbp/sync.ts`.

For each instance:

1. Take the materialised source, with the instance's own parameters applied (§ Own parameters), and mirror and turn it with the placement.
2. **Align** it to the old members as they are in the parent: find the shift that lines up the most of them by name and position, with the alignment of the blueprint diff (06 § 7, `alignmentOffset`). A source re-exported from the game is re-centred, and a source that grew on one side would otherwise move in the parent. The placement's offset absorbs the shift, so unchanged entities stay where they are in the parent. A shift that is not whole tiles, or would put rails off the rail grid, is not taken.
3. **Match** old members to new entities with the diff's passes (06 § 7, `matchEntities`: identical, same name, same type, at the aligned position).
4. **Write:**
   - A matched entity is replaced in place: it keeps the parent `entity_number` and its place in `entities`.
   - Unmatched old members are removed, with their wires (05 § Entity commands, Delete).
   - New entities (matched to no member) are added with the rules of placing (05 § Replacing): they are appended with fresh numbers and replace the parent's own entities they land on, whose wires to entities that stay move to them. One that lands on a member of another instance (in the update or not) is left out and recorded in `shared` with that member; the source's wires to it go to the member. "Kept 1 entity of sub-blueprint Unloader; …" is shown only for an entity that was not shared before, so propagating an update does not repeat it.
   - A wire between a member and an entity in its old `shared` list is the instance's own: it is replaced by the source's, like the wires among members, so a wire the source drops goes and none is added twice. Wires are written once each, whichever way round they were stored.
   - All wires between members are replaced by the source's, remapped. So are train schedules whose locomotives are all members and stock connections of members.
   - **External wires** (one end a member, the other an entity outside the instance) are kept when their member was matched and still has that connector (the same entity name always has it; otherwise its wire connectors decide, 05). Otherwise they are dropped and listed in the command's warnings ("Dropped 2 wires to entities no longer in Unloader.").
   - The instance's tiles are replaced by the new ones (a tile that differs in any field is replaced whole): cells it no longer covers are cleared. A new tile on a cell of another instance is left to that instance, with a warning ("Unloader: 2 tiles left to other sub-blueprints.").
   - The entries are merged into the parent's `parameters` once for the whole update (§ Parameters): the entries the updated instances hold take the new contents or go, new ones are added. `SyncContext.otherEntries` holds the keys of the parent's other instances.
5. Update `source`, `title`, `placement`, `members`, `shared`, `tiles`, `parameters` (empty), `entries`, `hash`, `overrides` (its keys refreshed) and `own`.
6. Overlaps of changed matched entities with the parent's own entities or other instances are warnings (checked once per update); matched entities stay in place and replace nothing.

Two options serve re-adding after Replace from string (§ Replacing the parent): `keepPlacement` skips step 2, and `refuseBlocked` refuses the update where step 4 would replace an entity or newly leave a new one out for another instance's member.

Only what differs is written: an update from an unchanged source changes nothing and adds no undo step, whatever the order of the instances. An instance listed twice in one update is refused. Each instance is planned on the parent as it was before the update, and the wires, removals, train references and tiles are written in one pass at the end, so 100 instances of a 200-entity source update in well under a second.

A new source that is empty is refused ("Unloader is empty, so it cannot be placed."). The caller refuses one that is not a blueprint or would form a cycle (step 3).

## Replacing the parent

A parent is often edited in the game and pasted back with Replace from string (10 § Updating the base). The game re-centres the blueprint and renumbers its entities on export, so `replaceItem` keeps the replaced blueprint's links by matching (`relinkInstances` in `src/core/subbp/relink.ts`, `relinkReplaced` in `src/core/edit/subbp.ts`; asked for by the user on 2026-12-09, so that instances need not be placed again after each edit in the game; before, every link was dropped):

1. **Align** the old blueprint to the new one: the shift that lines up the most entities and tiles by name and position (`alignmentOffset`, as § Updating an instance step 2; tiles count too, so a parent of tiles only aligns). A shift that is not whole tiles keeps no links.
2. **Match** old entities to new ones with the diff's passes at the shifted position (`matchEntities`: identical, same name, same type with game data, so an inserter upgraded in the game still matches).
3. **Relink** each instance: a member points at the entity its old entity matched; one that matched nothing is **removed**. A member whose entity now differs (other fields, or another prototype) is **changed**, but not when the game only wrote out defaults the old entity left out (06 § 7, Game defaults: a blueprint exported, imported into the game and exported again has no changed parts); so is a tile cell with another tile. The placement's offset and the tile cells move by the shift; a cell with no tile is removed. `shared` and `entries` keep only what the new blueprint still has. `source`, `title` and `hash` are kept.
4. An instance with nothing left is dropped (counted in the "Removed N sub-blueprint links" warning). An instance with removed or changed parts gets a **choice** (decided by the user on 2026-12-09: it must not stay linked to a source it no longer matches):
   - **Unmark** detaches it (`detachInstances`): its entities stay as they are, without the link.
   - **Re-add in full** updates it from its source (`syncInstances` with `keepPlacement`, which keeps the relinked placement instead of aligning, and `refuseBlocked`): removed parts are placed back and changed ones reset to the source, as in § Updating an instance. When an entity stands where the source builds (the parent's own, or a member of another instance it did not share before), the re-add is refused rather than replacing it: "inserter at 40.5, 20.5 stands where Unloader builds iron-chest." (with "(and 2 more)" when there are several). An entity the instance shared with another that is now unmarked is the parent's own, but does not block when it is the one the source builds there (same name, position and direction): it becomes a member of the re-added instance before the update (`takeOverShared`), keeping its number, so other instances that share it still do. When several that share it are re-added, the first in the list gets it. So two instances that share poles can each be re-added, whatever is chosen for the other. A source changed since the instance was synced brings that change too.
   - Without a choice (an accepted agent `propose_import`), the instance is unmarked with a warning: "Unmarked Unloader: 1 part removed and 2 parts changed in the game."

The replace, the relink and the choices are one `replaceItem` step (`choices` by instance id, `sources` materialised by entry id, `lookup`, `db`), and undo restores the old blueprint and links.

Replacing a folder from a book string does this for each matched blueprint, with the same choices in its review (08 § Replacing a folder).

**Dialog.** When the pasted string leaves instances with removed or changed parts (`prepareReplace` in `store/replace-actions.ts`), the Replace dialog shows a second step listing them ("Unloader: 1 part removed", `replace-row` with `data-instance`), each with **Unmark** (`replace-unmark`) and **Re-add in full** (`replace-restore`). It reads each source (`freshSource`) and tries each re-add on a copy (`reviewReplace`); when a re-add is refused or the source cannot be read, Re-add is disabled and the reason shown (`replace-blocked`). **Replace** (`replace-apply`) is enabled once every row has a choice; Cancel changes nothing. A string with no such instances replaces at once, as before.

## Locking

Changes to the inside of an instance are refused with "Part of sub-blueprint Iron unloader. Edit the source, or detach it." This is the second exception to "the editor never blocks" (05 § Principles). Without it, an update would silently undo the edit.

The check is generic: after any command, `execute` compares each blueprint that has instances and that the command changed (`lockProblem` in `src/core/subbp/lock.ts`): a member entity that changed or went away, a wire between two members of one instance added or removed, or a tile on an instance's cell changed rejects the edit. So property edits, Raw JSON, agent ops and later commands are covered without each checking. The sub-blueprint commands keep the records in step themselves and skip it (`ownsInstances` on the state command). Book edits that move or remove a whole blueprint are left to the book commands, which carry its links (§ Instance).

- **Refused:** property, recipe, quality, module, circuit and Raw JSON edits on a member; moving, turning, mirroring or deleting only some members of an instance; a wire between two members of the same instance; tile edits on an instance's cells (the tile brush skips those cells before it runs, and the status bar says how many; `lockedCells`).
- **Allowed:** a wire between a member and an entity outside the instance; placing or pasting entities over an instance, which keeps the members and leaves the new entities there out (05 § Replacing); any edit to the parent's own entities.
- **Whole instances:** a selection that holds every member of an instance moves, turns, mirrors and deletes through `transformInstances({ path, indexes, lookup, transform })`, which runs the ordinary entity command and then composes the transform into each instance's `placement` (the offset goes where the transform takes it; a quarter turn adds to `turns`; a mirror flips `mirror` and reverses the turns, a vertical one adding half a turn) and moves its tiles along, or removes the deleted instances with their tiles and the entries only they held (§ Parameters). An instance only partly in the selection is refused with the lock message. Instances of tiles only have no entities to select: `ids` names them. With instances in the selection, it turns and mirrors around the selection's box rounded out to whole tiles (the entity command's own pivot, shifted after), so rolling stock or a box off the tile grid cannot leave an offset that is not whole. A placement an update could not use is refused: an offset that is not whole tiles, or rails no longer on the parent's rail grid ("That would put the rails off the rail grid."). So is moving an instance's tiles onto another instance's cells. A move by zero changes nothing. The ordinary entity commands on members are refused, so the store uses `transformInstances` whenever the selection holds a member. Selecting one member selects its whole instance (§ Canvas).
- Agent proposals go through the same commands, so they are refused in the same way (07): `runOps` gets the document's links, so a refused op is reported per op.

## Out of date

An instance is **out of date** when the hash of its source differs from `Instance.hash` (`isOutOfDate` in `hash.ts`). `sourceHash` is a 64-bit FNV-1a (UTF-8 bytes, 16 hex digits) over the JSON of the **resolved** source's `entities`, `wires`, `schedules`, `stock_connections`, `tiles` and `parameters` (after the variant). So it changes when the source or its base (for a variant) changes, a renamed variable included, and not when a source is saved without changes or only its label, description, icons or snapping change. Until build step 7 the editor worked formulas out, and the hash had a second part after `:`, a hash of the game data the formulas read (`{ p0_s: 100 }`). The game works them out now, so a new hash has no second part; `isOutOfDate` compares only the first part when the current hash has none, so instances placed before stay up to date until their source changes.

- When a blueprint with instances is shown, the renderer reads every source of its instances (once each), materialises it, and checks the hashes (`useSourceCheck` in `store/subbp-sources.ts`). A source read is kept until its entry is saved again (its `updatedAt`, and its base's for a variant) or other game data is loaded, so saving a source while its user is open marks that user's instances at once, and Update, swap and Show changes reuse the source the check read (`freshSource`). A source that cannot be read marks nothing; Update reports why.
- Out-of-date instances get an orange outline, "Out of date" in the inspector and in the Contents group ("2 of 3 out of date"), and a bar above the canvas for the shown blueprint: "3 sub-blueprints are out of date. [Update all] [Show changes]". **Update all** updates them as one undo step (`updateInstances`). **Show changes** works the update out on a copy (`previewUpdate`: `syncInstances` through `execute` on the document's state, which is left unchanged) and previews the result on the canvas in the diff colours, read-only, like an agent proposal (07 § Proposal review): green added, yellow changed, red removed. The bar then offers Update all and **Back**. Any edit, or another tab or book page, ends the preview. (The spec first said the diff view of 06 § 7, but that compares two open documents; the canvas preview needs no second document. Changed in build step 5.)
- An instance whose source entry no longer exists is **missing**. Its entities stay, its outline is red, and its inspector offers **Detach** and **Relink…** (pick another blueprint or variant from the library; a relink is a `syncInstances` with the new source).

## Propagation on save

Saving a blueprint or variant entry that other entries use opens **Update blueprints that use Unloader** (`PropagateDialog`, `store/subbp-propagate.ts`) once the save is done:

- The list holds every entry that uses the saved one, directly or indirectly, in update order (`usersInOrder` in `graph.ts`: an entry comes after every entry in the list it uses, ties by title). A base counts as used by everything that uses one of its variants, at every level: a user of a variant of Station comes after Station. All rows are ticked. The help text says that each update is an undo step in that blueprint.
- When the dialog opens, the whole chain is worked out in memory, without saving (`checkPropagation`): each row is read (from its tab when it is open), its instances whose source is the saved entry or an earlier row (or a variant of one) and whose hash differs are updated on a copy, and later rows materialise their sources from those copies. Each row then says "1 sub-blueprint to update", "Up to date", or why it will be skipped or cannot be updated. **Show changes** opens the row's changes below it: the entities added, changed and removed, the wires and tiles that change (the blueprint diff's counts, 06 § 7), and the update's warnings. (The spec first said a diff preview; the canvas preview of § Out of date needs the entry open in a tab, and the dialog covers the canvas, so the counts are shown instead. Decided in build step 6.)
- **Update and save** goes down the ticked rows. For each entry: read it (string, history, links), run `syncInstances` for its out-of-date instances from changed sources (one undo step per blueprint of a book that has some), and save it (string, history with the new step, links). The sources are read from the library, so each row sees the rows saved before it. An entry that is open in a tab is updated in that tab:
  - When the tab is clean, it is saved too.
  - When the tab has unsaved changes, the update is applied but not saved, and the entries that use it are skipped ("Station has unsaved changes. Save it to update Train grid.").
- A row that fails (unreadable entry, broken links file, a source that cannot be read, rejected command) is reported, and the entries that use it, at any depth, are skipped ("Station could not be updated, so Train grid is skipped."). The others go on. An unticked row is left as it is; its users still take their updates from other changed sources. Each row then says what happened ("Updated 1 sub-blueprint and saved"), and the dialog offers **Close**.
- Only instances from the changed sources are updated: an instance that was out of date for another reason stays so, and shows the bar when its entry is opened.
- **Skip** leaves the users as they are (the source is already saved). Users that are not updated show the out-of-date bar when opened.
- The dialog is not shown when nothing uses the saved entry. Saving a new entry never shows it.

## Library

```
userData/library/
  entries/<id>.links.json      { version: 2, instances: Instance[] }
```

- Written with the string at every Save (`links` on `create` and `update`; none, or no instances, removes the file), validated with Zod on read and write (08 § Principles). An entry without instances has no file. `read` returns the instances with the string (`links`), and a broken file as `linksBroken`: the entry opens without links, the entities stay as plain entities, and the panel shows the message.
- `EntryMeta.uses?: string[]`: the source entry ids of its instances, written at Save. Main computes it from the instances it is asked to save (the renderer's list is not trusted), keeping only blueprint and variant entries that exist, and never the entry itself. It refuses a save that would close a cycle ("Station already uses Unloader, so it cannot go inside Unloader."; "Iron unloader is a variant of Unloader, so …"). A variant counts as using its base. The graph is `src/core/subbp/graph.ts` (`reaches`, `cycleMessage`, `directUsers`); the renderer checks the same before placing, and lists users from the index it already holds, so there is no `users` call.
- A document that is not in the library can have instances. They are saved with it when it is saved to the library for the first time.
- **Deleting** an entry that others use says so in the confirmation ("Used by 3 blueprints. Their copies stay, without a link."); a base counts the users of its variants. Their instances become missing.
- **Panel:** entries that use sub-blueprints show a small "uses N" marker (`library-uses`). Entries that are used get a **Used by…** hover button (`library-used-by`), which lists the users (`library-users`, `library-user`) and opens one on a click.
- Limits: 10,000 instances per blueprint, 64 MB per links file.
- Version 1 files, from when documents were books, held a list per book path (`''` for a lone blueprint, `'0/2'` in a book). Reading one takes the `''` list; converting an old book entry gives each new entry its own (`readBookLinksFile`). The next Save writes version 2. Undo history files up to version 2 recorded patches under `links.instances['']`; reading one takes that key out of the paths and values, and drops a history that changed another book item's links (08 § Undo history).

## Canvas and UI

- **Placing:** drag a blueprint or variant entry from the Library panel onto the canvas, which places an instance where it is dropped, or use the entry's **Place as sub-blueprint** hover button (`library-place`). The materialised source is then in hand like the paste ghost (05 § Copy and paste; the paste tool holds the source and its orientation, `PasteState.instance`): `R` / `Shift+R` turn, `F` / `G` mirror (composed into the placement's turns and mirror), a click places an instance, and the source stays in hand, so a grid is laid by clicking along it. **`Shift`+click** first asks for its parameters, as the game does when a parametrised blueprint is placed (asked by the user on 2026-12-15): a dialog (`place-parameters-dialog`) shows the rows of the instance inspector's Parameters (§ Own parameters) with nothing set, and the cursor is on the first parameter (a number field is focused with its text selected; an item picker opens with its search focused). **Place** places the instance with what was filled in as its own parameters, as one undo step (`placeInstance` with `overrides`: placed as the source, then brought to its own parameters where it stands, as `syncInstances` with `keepPlacement` does). What is left empty follows the source. **Cancel** or `Escape` places nothing, and the source stays in hand. A source with no parameters to show is placed at once. Outside the dialog, `Escape` drops the source. The status bar says "Placing Unloader as a sub-blueprint". A book, a planner, a variant document as parent, an empty source, or a source that would form a cycle is refused with a message ("Train grid already uses Station, so it cannot go inside Station."; "Grid cannot go inside itself."). Variants can be dragged onto the canvas, not onto folders.
- **Outlines:** each instance has a dashed outline around its members' footprint and tile cells (`instanceBoxes`), labelled with the source title (and "· variant"). It is orange when out of date and red when the source is missing. The app has no View menu: a **Sub-blueprints** checkbox in the status bar (`subbp-outlines-toggle`, shown while the blueprint has instances) turns them off.
- **Selection:** clicking a member selects the whole instance, and a box select takes whole instances (Shift adds whole instances; Ctrl toggles each instance as one: off when all of it is selected, otherwise all of it comes in; `withWholeInstances`). `Alt`+click selects one member to inspect, even the only member of an instance: its forms are read-only ("Part of a sub-blueprint: edit the source, or detach it."), as are the forms of any selection that holds members. The selection is entity indexes, so what they cannot say is kept beside it (`useSelectionNote`, valid only for the selection it was made for): the Alt+click, and the instances selected by id from Contents, which lets an instance of tiles only be selected, inspected, moved and deleted. After an update or swap, the updated instances are selected again by id, since members may have been removed and appended.
- **Inspector** for a selection of whole instances and nothing else (`InstanceInspector`, `selectionParts`): for one instance, the source (with **Open source**), the state (linked, out of date, or missing from the library), the member count and the placement; a **Variant** picker listing the base and all its variants (choosing one swaps the instance); and the buttons **Update**, **Detach** and **Relink…**. Below them, **Parameters** (`subbp-parameters`, collapsed until opened with `subbp-parameters-toggle` or while the instance has none of its own) sets its own parameters (§ Own parameters) with the test ids of 10 § Editing a variant: a formula says "(worked out: 4000)" when the editor did, an ingredient "(worked out: iron-plate)" (`parameter-relation-worked-N`), a changed number its names in the parent ("in the parent: Stack 2, stack_2", `parameter-own-N`), and **Reset parameters** (`subbp-parameters-reset`) drops them all. The rows run the variant commands on a definition that holds only the instance's changes (`changeOwnParameters` in `store/subbp.ts`, `ParameterTargetContext`). For several instances: the counts by source, how many are out of date, the same buttons, and the Variant picker when they share a base (it shows "Mixed" when their sources differ). Update and swap read each source once (`updateInstances`), and are refused for a source that is no longer in the library ("Unloader is no longer in the library: relink or detach it."). The warnings of an update show like those of any command. **Relink…** opens a list of the library's blueprints and variants, with a search, leaving out those that would form a cycle (`relinkChoices`).
- **Contents panel** (04): a Sub-blueprints group below the shown item lists the instances of the shown blueprint by source, with their count ("2 of 3 out of date" when some are), or "missing"; an out-of-date instance's row says so, and so does one with own parameters. Clicking a source selects all its instances, and clicking an instance's row selects it.
- **Detach** (`detachInstances`) removes the instance records and leaves the entities as ordinary entities of the parent. Undo brings the link back.
- Test ids: `subbp-inspector`, `subbp-source`, `subbp-state`, `subbp-open-source`, `subbp-variant-picker`, `subbp-update`, `subbp-detach`, `subbp-relink`, `subbp-relink-dialog`, `subbp-relink-search`, `subbp-relink-entry`, `subbp-contents`, `subbp-contents-source`, `subbp-contents-row`, `subbp-select-outside`, `subbp-stale-bar`, `subbp-update-all`, `subbp-show-changes`, `subbp-changes-close`, `propagate-dialog`, `propagate-row` (`data-entry` = the entry id), `propagate-tick`, `propagate-state`, `propagate-show-changes`, `propagate-changes`, `propagate-skip`, `propagate-submit`, `propagate-close`. Outlines are drawn on the canvas, so they have no element of their own: the canvas exposes `data-instances` (`12 stale 3 missing 0`) and `data-outlines` (how many are drawn in view) for tests.

## Outside the instances

Asked by the user on 2026-12-11: take what a grid has besides its instances (an unloader station, say) as a blueprint of its own, to reuse it next to another instance, such as an unloader for another grid system that differs by a few tiles.

- **Select outside** (`subbp-select-outside`, in the Contents panel's Sub-blueprints heading) selects what belongs to no instance of the shown blueprint (`outsideInstances(blueprint, instances)` in `src/core/subbp/outside.ts`, `selectOutsideInstances` in `store/subbp.ts`):
  - every entity that is not a member;
  - every member at the far end of a wire from such an entity, so that Copy and New blueprint keep the wire (user decision: keep the far end, rather than drop the wire or split it off as an instance). A wire between two members, of one instance or of two, takes nothing;
  - the tiles no instance placed (`lockedCells`), kept in the selection note as cells (`SelectionNote.cells`) and taken along by Copy and New blueprint (05 § Copy and paste), which read the tiles at those cells when they run, so a tile erased since is left out. The instances' own tiles stay behind.
- It is a selection, not a filter: the canvas still shows everything, and the usual actions (Copy, New blueprint from the selection) make the blueprint. The far-end members make it a selection that holds members, so its forms are read-only and moving or deleting it goes through `transformInstances` as for any such selection (§ Locking).
- The status says what was taken: "Selected 40 entities outside sub-blueprints, 3 sub-blueprint entities wired to them, 120 tiles." A blueprint with nothing outside its instances says "Every entity here belongs to a sub-blueprint."

## Commands

In `src/core/edit/subbp.ts`. They take `{ path, … , lookup }` like the entity commands (05).

| Command | Notes |
| --- | --- |
| `placeInstance({ path, id, source, title, materialised, placement })` | § Materialising. Label "Place Iron unloader". |
| `syncInstances({ path, updates, sources, db?, swap?, label?, mergeKey? })` | § Updating an instance. Also swap and relink. An update with `overrides` gives the instance new own parameters (`null` drops them), under the edit's `label`. |
| `detachInstances({ path, ids })` | § Canvas and UI. |
| `transformInstances({ path, indexes, ids?, transform })` | Move, rotate, mirror or delete a selection with whole instances (§ Locking). |

## Export and other features

- **Export** is unchanged: the parent's materialised blueprint, renumbered as in 05 § Export. Links are never exported.
- **Copy** of instance entities copies plain entities (the clipboard is a string, 05 § Copy and paste). Pasting does not make instances (§ Not yet). **New blueprint from the selection** makes plain entities too.
- **Analysis, diff and the circuit debugger** work on the materialised blueprint, unchanged.
- **Agent:** read tools see the materialised blueprint. Entity ops that touch members are refused when they are applied, with the lock message. The agent finds sources with `search_library` and places, moves, turns, mirrors, deletes, swaps, updates and detaches whole instances, and sets their own parameters, with the instance ops of `propose_edits` (07 § Write tools), which run the commands above; proposals draft the links with the envelope, so `draft: true` reads show the result. Relink stays a user action. The context block lists the blueprint's instances by title, `list_instances` and the `instances` of `query_entities` say which entities are members, and the `sub-blueprints` guide (07 § Guides) explains the lock and the instance ops.

## Implementation layout

- `src/core/subbp/`: `types.ts` (Instance, Placement and the links file schema, `readLinksFile`), `materialise.ts`, `overrides.ts` (`applyOverrides`, `workOut`, `TakenNames`, § Own parameters), `parameters.ts` (`entryKey`, `mergeEntries`, `inOrder`, `instanceEntryKeys`, `computeDependents`), `formula.ts` (dependent formulas), `place.ts` (`orient`, `orientPoint`, `place`, `checkRailGrid`), `hash.ts` (`fnv1a64`, `sourceHash`, `isOutOfDate`, `staleInstances`), `sync.ts` (`syncInstancesIn`: align, match, write; `syncOverlaps`), `lock.ts` (`lockProblem`, `lockedMembers`, `lockedCells`, `lockMessage`), `graph.ts` (`sourcesOf`, `reaches`, `cycleMessage`, `directUsers`, `usersInOrder`), `outline.ts` (`instanceBoxes`), `outside.ts` (`outsideInstances`, § Outside the instances), `relink.ts` (`relinkInstances`, `differsText`, § Replacing the parent)
- `src/core/analysis/match.ts`: the diff's alignment and matching passes, shared with `sync.ts`
- `DocumentLinks.instances` in `src/core/edit/state.ts`
- `src/core/edit/subbp.ts` (the commands), and the lock check in `execute` (`history.ts`)
- `src/main/library/store.ts`: the links file with `create`, `update` and `read`, `uses`, and the cycle check (no new `LibraryCall` names)
- `src/renderer/store/subbp.ts` (placing, whole-instance selection and commands, update, swap, relink and detach, the tile brush's locked cells, outlines), `store/subbp-sources.ts` (reading a source, the out-of-date check), `store/subbp-changes.ts` (Show changes and the canvas preview), `store/subbp-propagate.ts` (propagation on save; `saveClosedEntry` in `store/library.ts` saves an entry that is not open, and `runCommandIn` in `store/documents.ts` updates a tab that is not shown), `canvas/outlines.ts`, `components/SubbpStatus.tsx`, `components/SubbpStaleBar.tsx`, `components/RelinkDialog.tsx`, `components/PropagateDialog.tsx`, `components/PlaceParametersDialog.tsx`, `panels/InstanceInspector.tsx`, `panels/InstanceParameters.tsx`, `panels/parameter-target.ts`, `panels/SubbpContents.tsx`

## Testing

- **Materialise and place** with every turn and mirror, including rail blueprints (the rail grid kept) and `train_with_schedule.txt` (schedules and stock connections remapped).
- **Sync:** an unchanged source changes nothing. A source with added, removed and changed entities, a re-centred source (re-exported from the game) and a grown source keep unchanged entities in place, keep external wires to matched members, drop the others with a warning, and keep entity numbers of matched members.
- **Variants:** one parent with instances of two variants and the base; updating the base updates all of them, each with its own values. A swap keeps the placement and external wires.
- **Parameters:** placeholders shared with the parent, entries merged once with their names, variables and formulas, a differing number entry kept with a warning, entries updated and removed only when the updated instances hold them, a record from before build step 7, the warning for a formula that reads a filled placeholder, and both updated stations in one parent with a variant on `parameter-1` and renamed variables (`subbp.test.ts`, `edit/subbp.test.ts`, `tests/unit/subbp-corpus.test.ts`). `computeDependents` with and without game data.
- **Own parameters:** an item, a number, a formula, names and a renamed placeholder on one of several instances; formulas worked out, partly worked out and without game data; nothing changed by an update from an unchanged source; kept over a changed source; reset and delete leave nothing behind (`overrides.test.ts`); two items loaded with one corpus station (`subbp-corpus.test.ts`); one undo step in the store (`subbp.test.ts`) and a relaunch (`tests/e2e/subbp.spec.ts`). Filled in before placing: the same result as placing and then changing, in one step (`overrides.test.ts`); Shift+click asks, or places at once with nothing to ask (`subbp.test.ts`); the dialog with the cursor on the first parameter, and one undo step (`tests/e2e/subbp.spec.ts`).
- **Dependencies:** a filled-in recipe brought along, clashes and places reported, the order of the list, and ingredients worked out for one instance, with and without game data, and back (`tests/unit/parameter-relations.test.ts`).
- **Locking:** each refused and allowed edit in § Locking, and agent ops.
- **Replacing the parent:** a re-centred, renumbered re-export keeps every member, tile and placement (an update then changes nothing); a tiles-only parent aligns by its tiles; an instance with removed or changed parts is unmarked without a choice (with a warning) or on Unmark, and re-added in full on Re-add (an upgraded member included, the placement kept), in one undo step; a re-add is refused when an entity stands in the way, but not for an entity shared with an instance that is unmarked; defaults the game writes out are no change; a blueprint with nothing of an instance drops it (`edit/subbp.test.ts`, `store/replace-actions.test.ts`). E2E: the dialog's Re-add and a blocked re-add then Unmark (`tests/e2e/subbp.spec.ts`), and a real grid replaced with the game's re-export of it (`tests/e2e/replace-export.spec.ts`).
- **Cycles and order:** a chain of three, a diamond (two paths to one source), and a refused cycle through a variant.
- **Propagation:** clean and dirty open tabs, a failing entry with its users skipped, and the persisted history step of an updated entry that was not open.
- **Round trip:** the parent's exported string is an ordinary blueprint that round-trips (02), and a links file survives save and reopen.
- **E2E:** drag two variants into a new blueprint, save it, and find the links after a relaunch; an unloader → station → grid chain where saving the unloader updates the open station and the closed grid, and the grid opens updated, with its undo step.

## Build order

Each step is one PR. 10's step 1 (the edit state) comes first.

1. Core: materialise, place, parameters and formulas, hash, with unit tests.
2. Core: sync (align, match, write), the lock check in `execute`, and the instance commands (built).
3. Library: the links file, `uses`, cycles. Placing from the Library panel, with outlines (built). The selection commands (move, turn, mirror, delete) already go through `transformInstances` when the selection holds a member, so a box over whole instances moves and deletes them; selecting a whole instance from one member is step 4.
4. Selection, the instance inspector, swap, detach, relink, the Contents group (built).
5. Out-of-date checks on open, the bar, and Show changes (built).
6. Propagation on save (built).
7. Shared placeholders and inherited parameters: no renumbering, number entries and formulas copied with their names and variables (asked 2026-12-08, built).
8. Own parameters of an instance (asked 2026-12-13, built).
9. Dependencies that survive in the parent, set on an instance and worked out (asked 2026-12-14, built).

## Not yet

- Per-instance changes of a member's settings that are no parameter value (a station name, say; a variant can, 10 § Entity settings) (#153).
- Setting own parameters on several selected instances at once (#152).
- Pasting instances, and duplicating an instance with a shortcut.
- An analysis breakdown per sub-blueprint.

## Open questions

- Whether formula values can always be computed from the data dump. 10 § Open questions has the in-game checks.
- **(verify)** That `pN` in a formula is the parameter whose placeholder is `parameter-N`, and not the one at position N of the list (in every corpus blueprint they agree; a parent of several sources is where they differ), and that the game rounds a fractional result toward zero (#165).
- Whether a parent should take over a source's `snap-to-grid` when the parent has none (for example, a grid built from fixed-size cells).
