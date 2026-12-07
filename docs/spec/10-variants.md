# 10 — Blueprint variants

A **variant** is a library blueprint (the **base**) with some of its parameters set to other values, plus its own label, description and icons. It stores only what it changes. Its blueprint is worked out from the current base whenever it is shown, exported or placed, so a change to the base reaches every variant: values the variant did not set follow the base, values it did set are kept, and a new entity that uses a parameter picks up the variant's value too.

Example: one parametrised train unloader, with variants "Iron unloader" (`Provide` = iron plate, `Train Limit` = 2) and "Copper unloader" (`Provide` = copper plate). Fixing the unloader's inserter timing fixes both.

Decided by the user on 2026-12-07 ([00](00-overview.md#decisions-formerly-open-questions)):

- **A variant changes parameter values, label, description and icons.** Nothing else. A copy that differs in its entities is a separate blueprint (Save as new, 08), not a variant. So an update to the base always applies cleanly.
- **Exports stay parametrised.** A variant's string keeps every parameter of the base. The variant's values become the parameters' values, so the game still asks for each parameter when the blueprint is placed, with the variant's value already filled in. Nothing is taken out of the parameter list.
- Variants can be placed as sub-blueprints, and one parent can hold several variants of the same base ([11](11-sub-blueprints.md)).

**Status:** the edit state (§ Edit state, build step 1) is built. The rest is specified, not built.

## Background: parameters in the game

From the corpus (`provider_station.txt`, `quality_assembler.txt`; 02 § Blueprint object). A blueprint's `parameters` is a list of entries of two kinds:

```ts
type Parameter =
  | { type: 'id'; id: string; name?: string; parameter?: false;
      'quality-condition'?: { quality: string; comparator: string };
      'ingredient-of'?: string;              // another id parameter, e.g. 'parameter-0'
      [unknown: string]: unknown }
  | { type: 'number'; number: string; name?: string; parameter?: false;
      formula?: string;                      // e.g. '8*p0_s', 'p0_i1+p1_s'
      dependent?: boolean;                   // the value comes from the formula
      [unknown: string]: unknown }
```

- **Id parameters** stand for a signal, item, fluid or recipe. In the entities, the placeholder prototypes `parameter-0` … `parameter-9` take its place: `recipe: 'parameter-0'`, `filters[].name`, `first_signal: { name: 'parameter-0', quality: 'rare' }`. An entry can also name a real signal (`id: 'signal-P'`). With `parameter: false` the game lists it but does not ask for it.
- **Number parameters** are matched **by value**. The literal (`"3"` for Train Limit) is written in the settings that use it, and placing the blueprint replaces each occurrence of that value with the one the user enters.
- **Formulas** compute a dependent number from other parameters: `pN_s` (stack size of id parameter N), `pN_iK` (amount of ingredient K of parameter N's recipe). `ingredient-of` makes an id parameter the ingredient of another parameter's recipe. The full set of formula variables is not documented anywhere we can read. See § Open questions.

The editor keeps `parameters` lossless as before (02). This spec adds no new keys to the blueprint string.

## Principles

- **The variant is stored as a definition, never as a copy.** `resolveVariant(base, variant) → { blueprint, warnings, orphans }` is a pure core function (`src/core/variants/`). The library saves the definition only. The resolved blueprint is computed on open, export and placement.
- **The base stays a normal blueprint.** Editing it, saving it, exporting it and its undo history work as before. Saving it makes no change to the variants' files.
- **The resolved blueprint must be importable by the game.** It is the base with values substituted, so its shape is the base's shape: key order, unknown fields and entity numbers are kept.
- **Degrade gracefully.** Without game data, variants still resolve: substitution needs no prototype data. Only the checks in § Warnings and dependent formulas in sub-blueprints (11) need it.

## Variant definition

```ts
interface VariantDef {
  version: 1
  base: string                            // the base's library entry id
  label?: string                          // absent: the base's label
  description?: string                    // absent: the base's description
  icons?: { index: number; signal: SignalID }[] | null   // absent: the base's icons (with values substituted); null: no icons
  values: ParameterValue[]
}

type ParameterValue =
  | { key: ParameterKey; type: 'id'; value: SignalID }        // { type?, name, quality? } as in 02
  | { key: ParameterKey; type: 'number'; value: number }      // a 32-bit signed integer, as circuit values are

interface ParameterKey {                  // how a value finds its parameter again after the base changes (§ Matching)
  id?: string                             // id parameters: 'parameter-0', or the real signal name
  name?: string                           // the parameter's name when it was set
  index: number                           // its position in the list when it was set
  number?: string                         // number parameters: the base value when it was set
  formula?: string
}
```

- Only parameters the variant sets have a value. Everything else **inherits** from the base.
- Dependent number parameters (`dependent: true`) cannot be set. The game computes them.
- A base must be a library entry whose root is a blueprint (08). A blueprint inside a book cannot be a base yet (§ Not yet).
- A base without parameters can still have variants. They change only the label, description and icons, which is how a sub-blueprint can show its own name in a parent (11).

## Resolving

`resolveVariant(base, variant)` works on a copy of the base blueprint:

1. **Match** every value to a base parameter (§ Matching). A value that matches nothing is an **orphan**. It is kept in the definition, listed in the UI, and skipped.
2. **Id parameters.** For each set id parameter whose base entry is a placeholder (`id: 'parameter-N'`):
   - Every reference to `parameter-N` in the blueprint becomes the value. That covers entities, icons, schedules and the `id` of other entries that point at it (`ingredient-of`). The references are found by walking the JSON and checking known name fields (`idFields` in `src/core/variants/fields.ts`, from the corpus and `runtime-api.json`: `SignalID.name`, `recipe`, filter `name`, `ItemIDAndQualityIDPair.name`, …), not by matching strings anywhere.
   - In a `SignalID` field, the value's `type` is written too, left out for `item` as the game does (02 § Version handling). In a plain name field (`recipe`, a filter's `name`), only the name is written. Any `quality` already at a reference is kept. The value's own `quality` is used only where the reference had none.
   - The entry's `id` becomes the value's name. The entry stays a parameter (no `parameter: false`), so the game still asks for it, with the variant's value filled in **(verify)**.
   - An entry that already names a real signal (`id: 'signal-P'`): its references to the old signal change to the new one in the same way, and `id` changes.
3. **Number parameters.** For each set number parameter whose base `number` is `n`, every **number slot** holding `n` gets the new value, and the entry's `number` becomes the new value as a string. Number slots are the settings the game parametrises (`numberSlots` in `fields.ts`): condition constants, arithmetic and decider constants, constant combinator and logistic filter counts, train stop limit and priority, inserter stack size override, … **(verify the full list in game)**. Positions, entity numbers, indexes and other numbers are never touched.
4. **Dependent parameters** keep their `formula`, `number` and slots. The game recomputes them when the blueprint is placed **(verify)**.
5. **Label, description, icons** are replaced when the variant has its own. The icons the base contributes go through step 2, so an icon of `parameter-0` shows the variant's item.
6. `version` stays the base's.

Substitution is by value, as in the game. So the warnings in § Warnings are the only places where a variant can surprise the user, and both cases are shown before export.

### Matching

The base can change in two ways: edited in the app, or replaced with a new string from the game (§ Updating the base). Re-exports from the game have no stable ids, so values find their parameter by these rules, in order, each parameter used at most once:

1. **Id parameters:** the same `id` (`parameter-3` stays `parameter-3`).
2. **Named parameters:** the same type and `name`, when exactly one parameter of the base has that name.
3. **Number parameters:** the same `number` and `formula` as when the value was set, when exactly one parameter fits.
4. **Fallback:** the same type at the same `index`, but only when the base has the same number of parameters of that type as when the value was set.

Anything else is an orphan. The variant shows it as "No longer in the base: Train Limit (was 3, set to 2)". The user can **assign** it to a parameter of the same type, which rewrites its key, or **remove** it. A value matched by rules 2–4 is quietly re-keyed on the next save of the variant.

### Warnings

Shown in the variant's panel and in the export dialog. None of them block the export (05 § Principles).

- **Shared value:** after substitution, two number parameters have the same value, or a number parameter's value equals a number in another slot that is not a parameter. The game would treat them as one ("Train Limit and Priority Step are both 8; the game will change them together").
- **Wrong kind** (needs game data): an id value of the wrong kind for its references, for example a fluid for a parameter used as a recipe or an inserter filter.
- **Quality condition:** the value's quality fails the entry's `quality-condition`.
- **Orphans**, as above.

## Library

Variants are library entries (08), stored with their base.

```
userData/library/
  entries/<id>.variant.json    the VariantDef
  entries/<id>.history.json    the variant's undo history, as for any entry (08 § Undo history)
```

- `EntryMeta.kind` gains `variant`, with `base: id` on the entry. A variant has no `.txt`. Its `title` defaults to its label, else "<base title> (variant N)".
- **Panel:** a variant is listed under its base as a child row (indented, with a "variant" badge). A base with variants can be expanded and collapsed like a folder. Variants move with their base. They have no folder of their own. Search matches variant titles and labels too, and shows them with their base. Test ids: `library-variant` (with `data-id`), `library-new-variant`.
- **New variant:** from a blueprint entry's menu, or the **New variant** button in a library document's Parameters section. It creates an empty definition (everything inherited) and opens it.
- **Deleting the base** deletes its variants too. The confirmation names how many, and how many blueprints use the base or its variants as sub-blueprints (11 § Library). A variant can be deleted alone.
- **Detach variant** (entry menu): saves the resolved blueprint as a new ordinary entry in the base's folder. The variant is kept.
- A variant's `updatedAt` is the time of its own last save. For sub-blueprints, what counts is a hash of the resolved blueprint (11 § Out of date), so a change to the base also counts as a change to its variants.
- Limits: 1,000 variants per base, 64 KB per definition.

## Editing a variant

Opening a variant opens a document tab whose canvas shows the resolved blueprint.

- **The canvas is read-only.** Entity tools, paste and the palette are off, with "This is a variant of Unloader. Edit the base to change entities. [Open base]" in a bar above the canvas. Selecting, the inspector (read-only), analysis, the circuit debugger and diff all work on the resolved blueprint.
- **Parameters section** (inspector, nothing selected): one row per base parameter, in base order. Each row shows the name (or the id), the base value, and the variant's value with a toggle: **Inherit** or **Set**. Id values use the signal picker (03): items, fluids, virtual signals and recipes, with quality. Number values use a whole-number field. Dependent parameters show their formula, read-only. Orphans are listed below with Assign and Remove. Label, description and icons have the same Inherit/Set toggle.
- **Commands.** Changes are commands in `src/core/edit/variant.ts` (`setVariantValue`, `clearVariantValue`, `assignOrphan`, `setVariantMeta`), so they are undo steps and make the document dirty like any edit (05). They change `links.variant` in the edit state (§ Edit state). After each one, the store resolves the blueprint again.
- **Save** writes `<id>.variant.json` and the history. The variant is not exported as a string.
- **The base open in another tab:** when the base is saved, open variants resolve again. Unsaved changes to the base are not seen by its variants until it is saved.

### Edit state

So that variant edits (and sub-blueprint links, 11) are undoable with the same history as entity edits, a command's draft becomes the document's **edit state**, not only the envelope:

```ts
interface EditState {
  envelope: BlueprintEnvelope
  links: DocumentLinks           // variant definition and sub-blueprint instances; {} for most documents
}

interface DocumentLinks {
  variant?: VariantDef                          // only in a variant document
  instances?: Record<string, Instance[]>        // by book path, '' for a lone blueprint (11)
}
```

- Existing commands keep working on a draft of the envelope, unchanged. Commands that change links are state commands (`defineStateCommand`), whose draft is the whole edit state (05 § Undo history). Patch paths gain the `envelope` or `links` prefix.
- History files on disk (08) move to `version: 2`. Version 1 files are read by prefixing every patch path with `envelope`.
- Links never go into the blueprint string. They are saved next to it in the library (this spec and 11).

## Export

- **Export** in a variant document exports the resolved blueprint, with the rules of 05 § Export (renumbering, game version stamp). The export dialog lists the warnings of § Warnings first.
- **Export with variants** (base entry menu, and in a base document's Parameters section): one blueprint book, labelled with the base's label, holding the base in slot 0 and each variant after it, in title order. Each item is resolved and exported as above.
- Library entries can be exported as before (08). A variant entry exports its resolved blueprint.

## Updating the base

A base is mostly changed in the game and pasted back. So library documents get **Replace from string…** (document menu, and `Ctrl+Shift+V` on a library document): it decodes a single-blueprint string (1.1 strings are migrated first) and replaces the shown blueprint with it in one undo step (`replaceItem`, 05 § Entity commands, labelled "Replace from string"). The label, description and icons of the new string are used, and so are its snapping settings. Saving then works as for any edit, and the variants follow the new base on their next resolve, re-matched by § Matching.

The Save of a base also checks its variants. When any value of any variant would become an orphan, the save dialog says so ("2 variant values no longer match a parameter: Iron unloader › Train Limit…") before saving, with Save anyway and Cancel.

## Agent access

Not yet. Read tools see a variant document's resolved blueprint like any other blueprint, and write tools are refused on it with "This is a variant: change its parameters, or edit the base".

## Implementation layout

- `src/core/variants/`: `types.ts` (the definition and its Zod schema), `fields.ts` (`idFields`, `numberSlots`), `match.ts` (§ Matching), `resolve.ts` (`resolveVariant`), `warnings.ts`
- `src/core/edit/variant.ts`: the variant commands. `src/core/edit/` changes for the edit state (§ Edit state)
- `src/core/library/`: the `variant` kind, `base`, and the definition file schema. `src/main/library/`: storage, with new `LibraryCall` names (`createVariant`, `readVariant`, `updateVariant`)
- `src/renderer/panels/ParametersSection.tsx`, variant rows in `LibraryPanel.tsx`, the read-only canvas mode in `src/renderer/canvas/`

## Testing

- **Resolve** on `provider_station.txt` and `quality_assembler.txt`: each id parameter, each number parameter, dependents kept, icons, and no other field changed (the resolved blueprint with no values set deep-equals the base).
- **Round trip:** resolving with values and then their base values again gives back the base exactly.
- **Matching:** renumbered, renamed, reordered, added and removed parameters, with the expected orphans.
- **Corpus pair:** a base and its variant both exported from the game, with the same values set in game (to add to `tests/corpus/`), so the resolved blueprint can be compared with the game's.
- **Library:** create, save, reopen, delete with the base, detach. History version 1 files still load.
- **E2E:** create a variant of a parametrised blueprint, set a value, export it, replace the base from a string, and see the variant follow it.

## Build order

Each step is one PR:

1. The edit state (`EditState`, history file version 2) with no new features: a pure refactor, with the corpus undo test still passing.
2. Core: the definition, `fields.ts`, matching, resolving and warnings, with unit tests.
3. Library storage and the panel rows. Opening a variant as a read-only document.
4. The Parameters section, the variant commands, and Replace from string.
5. Export of a variant, and Export with variants.

## Not yet

- Variants of a blueprint inside a book (needs a stable id for book items).
- Variants of variants.
- Setting a parameter's name or its "ask in game" flag in a variant.
- Agent tools.

## Open questions

- **(verify)** An id entry that names a real signal and is still a parameter: does the game ask for it on placement with that signal filled in? If it does not, a variant can only pre-fill number parameters, and id values would have to be filled in for good (taken out of the parameter list). That would change the user's decision above, so ask before building step 2.
- **(verify)** The full list of number slots the game parametrises.
- **(verify)** That dependent parameters are recomputed by the game on placement, and the full set of formula variables (`pN_s`, `pN_iK`, and any others such as products or crafting time). Test with a blueprint that uses each one, and record the results here.
