# 10 — Blueprint variants

A **variant** is a library blueprint (the **base**) with some of its parameters set to other values, some entity settings of its own (a station name, say), plus its own label, description and icons. It stores only what it changes. Its blueprint is worked out from the current base whenever it is shown, exported or placed, so a change to the base reaches every variant: values the variant did not set follow the base, values it did set are kept, and a new entity that uses a parameter picks up the variant's value too.

Example: one parametrised train unloader, with variants "Iron unloader" (`Provide` = iron plate, `Train Limit` = 2) and "Copper unloader" (`Provide` = copper plate). Fixing the unloader's inserter timing fixes both.

Decided by the user on 2026-12-07 ([00](00-overview.md#decisions-formerly-open-questions)):

- **A variant changes parameter values, names and formulas, entity settings, label, description and icons, and can leave entities out.** Nothing else (names, and the values below, added 2026-12-08; formulas and entity settings 2026-12-13; leaving entities out 2026-12-17). Where the entities are always comes from the base, and so do the entities a variant keeps: a copy that adds, moves or turns entities, or changes wires or tiles, is a separate blueprint (Save as new, 08), not a variant.
- **Number values stay parametrised.** A variant's number values become the parameters' values, so the game still asks for them when the blueprint is placed, with the variant's value filled in.
- **Id values are filled in** (decided 2026-12-07, after the in-game check in § Background showed that the game cannot pre-fill an id parameter). The value is written into the entities, and the entry stays in the parameter list unticked (`parameter: false`), so the game does not ask for it and the user can tick it again in game. Id parameters the variant does not set stay parameters. Nothing is taken out of the parameter list.
- Variants can be placed as sub-blueprints, and one parent can hold several variants of the same base ([11](11-sub-blueprints.md)).

Asked by the user on 2026-12-08 (build step 6), for grids of stations made from variants of one base:

- **An id value can be another placeholder** (`parameter-1`), which renames the parameter: `[item=parameter-0]` becomes `[item=parameter-1]` (§ Resolving step 2).
- **Dependent parameters can be set.** The variant's value is written into the slots and the entry's `number`, and the entry keeps its formula (changed later on 2026-12-08: setting a value first turned the entry into a plain number, which the user did not want), so the game still computes it on placement. The Parameters section offers the value the formula gives for the variant's values when game data is loaded (§ Resolving step 4), so each station of a grid carries its own stack-size amounts.
- **Values that are no parameter can be set**: a signal, item, fluid, recipe or amount in the settings that the base never ticked as a parameter (§ Settings values). Parameters without a name, these values among them, are hidden under a collapsed **Other values** section.
- **A variant can rename parameters** (§ Renaming).

Asked by the user later on 2026-12-08 (build step 7), with two new station strings (`updated_provider_station.txt`, `updated_requester_station.txt`):

- **A placeholder value can have a quality**: `[item=parameter-0]` becomes `[item=parameter-0,quality=uncommon]`, and the game still asks for the item (§ Resolving step 2). A value's quality, placeholder or not, replaces the quality its references already have, and becomes the entry's `quality-condition` (decided by the user: the station strings write `quality: "normal"` on every reference, so adding a quality only where none was changed nothing).
- **A variant can rename formula variables** (`variable`; § Renaming), and the formulas that read them follow.

Asked by the user on 2026-12-13 (build step 8):

- **A variant can have formulas of its own** (§ Formulas): an entry's `formula` is replaced in the variant, and the game computes the value from it.
- **A variant can have entity settings of its own** (build step 9, § Entity settings): the settings of a specific entity, such as a station's name, are replaced in the variant.

Asked by the user on 2026-12-14 (build step 10):

- **A variant can change what an id parameter depends on** (§ Dependencies): "ingredient of", "product of" and their item and fluid kinds, or independent.

Asked by the user on 2026-12-17 (build step 11):

- **A variant can exclude entities of its base** (§ Excluded entities): they are left out of its blueprint, with their wires, and a later change to the base does not bring them back. This changes the 2026-12-07 decision that the entities always come from the base.
- **Excluded entities are drawn faded** on the variant's canvas, so they can be selected and included again. They are never exported.
- **Parameters that only excluded entities used are unticked**, so the game does not ask for them. The entry stays listed, as filled-in ids do.
- **Delete excludes** the selected entities, and so does the inspector's **Exclude from variant** button. Each change is one undo step.

**Status:** the edit state (§ Edit state, build step 1), the core (matching, resolving and warnings, build step 2; `src/core/variants/`), library storage with read-only variant documents (build step 3), the Parameters section, the variant commands and Replace from string (build step 4), export (build step 5), placeholder values, set dependents, settings values and names (build step 6), qualities and formula variables (build step 7), formulas (build step 8), entity settings (build step 9), dependencies (build step 10), and excluded entities (build step 11) are built.

## Background: parameters in the game

From the corpus (`provider_station.txt`, `quality_assembler.txt`; 02 § Blueprint object). A blueprint's `parameters` is a list of entries of two kinds:

```ts
type Parameter =
  | { type: 'id'; id: string; name?: string; parameter?: false;
      'quality-condition'?: { quality: string; comparator: string };
      'ingredient-of'?: string;              // another id parameter, e.g. 'parameter-0'; or one of the 5 other kinds below
      [unknown: string]: unknown }
  | { type: 'number'; number: string; name?: string; 'not-parametrised'?: true;
      formula?: string;                      // e.g. '8*p0_s', 'p0_i1+p1_s', '4*ts'
      variable?: string;                     // a name other formulas use for this value, e.g. 'ts'
      dependent?: boolean;                   // the value comes from the formula
      [unknown: string]: unknown }
```

- **Listed but not asked:** an id entry has `parameter: false`; a number entry has `"not-parametrised": true`, written before `number` (2.1.25, `updated_provider_station.txt`). Both read as not asked (`BaseParameter.asked`).
- **Id parameters** stand for a signal, item, fluid or recipe. In the entities, the placeholder prototypes `parameter-0` … `parameter-9` take its place: `recipe: 'parameter-0'`, `filters[].name`, `first_signal: { name: 'parameter-0', quality: 'rare' }`, and rich text such as a station name `[item=parameter-0]` (`provider_station.txt`, `requester_station.txt`). An entry can also name a real signal (`id: 'signal-P'`). With `parameter: false` the game lists it but does not ask for it.
- **Checked in game (2.1.25, 2026-12-07):** ticking a real signal (iron plate) as a parameter turns it into `parameter-0` in the entities, and placing the blueprint asks for it with **no default**. So an id parameter cannot be pre-filled.
- **Number parameters** are matched **by value**. The literal (`"3"` for Train Limit) is written in the settings that use it, and placing the blueprint replaces **every** use of that value in the settings with the one the user enters (checked in game: every setting holding 7 became 9).
- **Formulas** compute a dependent number from other parameters. The variables, from the game's tooltip: `pN_i1` … `pN_i6` (item count of ingredient 1–6 of parameter N), `pN_r` (rocket capacity of parameter N), `pN_s` (stack size of parameter N), `pN_t` (crafting time of parameter N), where parameter N is the one whose placeholder is `parameter-N`. `provider_station.txt`'s Priority Step `8*p0_s` is 800 for iron plate. A number entry can also have a `variable` name that other formulas use (`requester_station.txt`: Train Size has `variable: 'ts'`, and Maximum is `4*ts`). `ingredient-of` makes an id parameter the ingredient of another parameter's recipe.
- **Dependency kinds.** The game's dialog offers Independent, Ingredient of, Product of, and the item and fluid kinds of both. They are written as one key on the id entry, `ingredient-of`, `item-ingredient-of`, `fluid-ingredient-of`, `product-of`, `item-product-of` or `fluid-product-of` (the key names are in the 2.1.25 executable; the corpus has only `ingredient-of`), with the other entry's `id`. Nothing is written for Independent.
- **Order matters.** The game works the list out from top to bottom, and "dependencies can only target parameters above them" (its own tooltip), formulas too. Which ingredient an entry gets follows from its place: in `quality_assembler.txt` six entries in a row are `ingredient-of: 'parameter-0'`, the first for the first ingredient **(verify** that each kind counts on its own**)**.

The editor keeps `parameters` lossless as before (02). This spec adds no new keys to the blueprint string.

## Principles

- **The variant is stored as a definition, never as a copy.** `resolveVariant(base, variant) → { blueprint, warnings, orphans }` is a pure core function (`src/core/variants/`). The library saves the definition only. The resolved blueprint is computed on open, export and placement.
- **The base stays a normal blueprint.** Editing it, saving it, exporting it and its undo history work as before. Saving it makes no change to the variants' files.
- **The resolved blueprint must be importable by the game.** It is the base with values substituted, so its shape is the base's shape: key order, unknown fields and entity numbers are kept. The one exception is a variant that excludes entities: what is left is numbered again (§ Excluded entities).
- **Degrade gracefully.** Without game data, variants still resolve: substitution needs no prototype data. Only the checks in § Warnings and **Use N** (§ Editing a variant) need it.

## Variant definition

```ts
interface VariantDef {
  version: 1
  base: string                            // the base's library entry id
  label?: string                          // absent: the base's label
  description?: string                    // absent: the base's description
  icons?: { index: number; signal: SignalID }[] | null   // absent: the base's icons (with values substituted); null: no icons
  values: ParameterValue[]
  names?: ParameterName[]                 // absent: every parameter keeps the base's name (§ Renaming)
  variables?: ParameterVariable[]         // absent: every number entry keeps the base's variable (§ Renaming)
  formulas?: ParameterFormula[]           // absent: every number entry keeps the base's formula (§ Formulas)
  relations?: ParameterRelation[]         // absent: every id entry keeps the base's dependency (§ Dependencies)
  entities?: VariantEntity[]              // absent: every entity keeps the base's settings (§ Entity settings); at most 1,000
  excluded?: VariantEntityKey[]           // absent: every entity of the base is in the variant (§ Excluded entities); at most 1,000
}

type VariantEntityKey = VariantEntity['key']

interface VariantEntity {                 // one entity's own settings
  key: {                                  // how they find the entity again (§ Entity settings)
    name: string                          // its prototype
    position: { x: number; y: number }
    hash: string                          // 64-bit FNV-1a of its settings in the base
    shared?: true                         // another entity of the prototype had the same settings
    only?: true                           // it was the only one of its prototype
  }
  settings: {
    path: string[]                        // keys from the entity down, at most 8: ['control_behavior', 'circuit_enabled']
    value?: JsonValue                     // absent: the key is removed
  }[]
}

interface ParameterFormula {
  key: ParameterKey
  type: 'number'
  formula: string                         // 1–1,000 characters, in the base's names
}

interface ParameterRelation {
  key: ParameterKey
  type: 'id'
  relation: { kind: 'ingredient-of' | 'product-of' | …; of: string } | null   // in the base's names; null: independent
}

interface ParameterVariable {
  key: ParameterKey
  type: 'number'
  variable: string                        // a formula name: a letter or _, then letters, digits or _; at most 100; not a game variable (p0_s)
}

interface ParameterName {
  key: ParameterKey
  type: 'id' | 'number'
  name: string                            // 1–500 characters
}

type ParameterValue =
  | { key: ParameterKey; type: 'id'; value: SignalID }        // { type?, name, quality? } as in 02
  | { key: ParameterKey; type: 'number'; value: number }      // a 32-bit signed integer, as circuit values are

interface ParameterKey {                  // how a value finds its parameter again after the base changes (§ Matching)
  id?: string                             // id parameters: 'parameter-0', or the real signal name
  name?: string                           // the parameter's name when it was set
  index: number                           // its position in the list when it was set
  count?: number                          // how many parameters of its type the base had then (rule 4)
  number?: string                         // number parameters: the base value when it was set
  formula?: string
  setting?: true                          // a settings value, not an entry (§ Settings values)
}
```

- Only parameters the variant sets have a value. Everything else **inherits** from the base.
- Dependent number parameters (`dependent: true`) can be set (§ Resolving step 4). Until then the game computes them.
- A base must be a blueprint library entry (08). A book's blueprints are entries of their folder (08 § Folders and books), so any of them can be a base.
- A base without parameters can still have variants. They change only entity settings, the label, description and icons, or leave entities out, which is how a sub-blueprint can show its own name in a parent (11).

## Resolving

`resolveVariant(base, variant)` works on a copy of the base blueprint:

1. **Match** every value to a base parameter (§ Matching). A value that matches nothing is an **orphan**. It is kept in the definition, listed in the UI, and skipped.
2. **Id parameters** (`replaceIds` in `src/core/variants/fields.ts`). For each set id parameter, every reference to its `id` (`parameter-N`, or the real signal an entry names) becomes the value, in one pass, so values that swap names do not chain:
   - References are looked for in the **settings**: the entities without their structural keys (`entity_number`, `name`, `position`, `direction`, `orientation`, `mirror`, `quality`, `items`, `tags`), the schedules and the icons. Tiles, wires, stock connections and snapping are never touched.
   - An object whose `name` is the id (a signal, or a filter) is pointed at the value. Its `type` follows the value: left out for items, as the game writes them (02 § Version handling), else written before `name` (or kept where it was). A value with a quality sets the object's `quality`, over any it had (in its place, or after `name`); a value without one leaves it as it is (changed in build step 7: the quality was first added only where none was).
   - A plain string equal to the id (`recipe`) becomes the value's name.
   - Signal tags in rich text (`[item=parameter-0]` in a station name; also `fluid`, `virtual-signal`, `recipe` and `entity` tags) become tags of the value's kind, and the value's quality replaces the tag's `quality=` (`replaceRichText`). Rich text in the blueprint's own label and description is not changed (§ Open questions).
   - A real signal with the same name as the entry's `id` still applies (its quality may be new, and the entry is filled in).
   - The entry's `id` becomes the value's name, and it gets `parameter: false` (right after `id`, as the corpus writes it), so it stays listed, unticked, and the game no longer asks for it (§ Background). Other entries' dependency on it (`ingredient-of` or another kind) follows it; their names and other keys are not changed. A value with a quality makes an existing `quality-condition` `{ quality, comparator: '=' }`.
   - **A placeholder value** (`parameter-0` … `parameter-9`) renames the parameter instead of filling it: every reference keeps its `type` and rich text tag kind and takes the new placeholder (`[item=parameter-0]` → `[item=parameter-1]`), the entry's `id` becomes it and the entry stays asked, and dependencies follow. **A placeholder value can have a quality** (build step 7), also the parameter's own placeholder (`parameter-0` at uncommon on `parameter-0`): every reference takes it as above (`[item=parameter-0,quality=uncommon]`), and the entry's `quality-condition` becomes `{ quality, comparator: '=' }`, added after `id` when the entry has none, so the game asks for an item of that quality. The parameter's own placeholder without a quality changes nothing. An entry that names a real signal, unticked, and is given a placeholder is asked again: its `parameter: false` goes (2026-12-13). Formulas follow too (asked by the user on 2026-12-08): `pN` reads the parameter whose placeholder is `parameter-N`, so renaming `parameter-0` to `parameter-1` turns `8*p0_s` into `8*p1_s` in every entry (`renameFormulaPlaceholders` in `fields.ts`); a fill leaves formulas as they are. Fills and renames are one pass by each reference's original id, so two placeholders can swap, a placeholder renamed onto one the variant fills is not filled, and a fill is never renamed. A settings value cannot take a placeholder (no entry would declare it, so the game could not place the blueprint): the picker does not offer them there, and resolving ignores one. When a rename leaves two asked entries on one placeholder, the game asks for it once (§ Warnings).
3. **Number parameters** (`replaceNumbers`). Every whole number in the settings that equals a set parameter's base `number` gets the variant's value, in one pass, and the entry's `number` becomes the value as a string. Numbers that are not amounts are skipped, so a parameter whose value is 0 or 1 does not rewrite them: keys `index`, `x`, `y`, `stack`, `inventory`, `locomotives`, `color` (its components), and any key ending in `_mode`, `_of_operation` or `_id` (read modes, a tank's `circuit_mode_of_operation`, speaker instrument and note ids). A corpus-wide test checks that only amounts change.
   - A base `number` that is not a whole number (blank, fractional) is left as it is, with a warning.
   - **Shared base values.** The game matches numbers by value, so parameters whose base `number` is the same share their settings. When a set parameter's value replaces them, every number entry with that base value (dependent ones too) takes the new value, so the list and the settings agree, and a warning names the others. When two set parameters share a base value and want different values, the one earlier in the list wins and the other is reported.
4. **Dependent parameters** keep their `formula`, `number` and slots (unless they share a base value, as above), and the game computes them when the blueprint is placed. A set dependent is replaced like any number parameter (step 3): its slots and its entry's `number` take the value, and the entry keeps `dependent`, `formula` and `variable`, so the game still computes it from the formula on placement, starting from the variant's value. A sub-blueprint parent gets the entry as it is, and the game computes it there too (11 § Parameters).
5. **Settings values** (§ Settings values) are replaced as in steps 2 and 3 (ids filled in, amounts replaced by value). They have no entry, so the parameter list is not changed. A schedule interrupt's title is never replaced, even when it equals a signal's name.
6. **Names** (§ Renaming) are written into the entries' `name` (added after `type` when the entry had none). **Variables** are written into the number entries' `variable` (added after `name`), and every formula in the list that reads a renamed variable reads the new one, in one pass, so two variables can swap (`renameFormulaVariables`; a function's name, as in `min(stack,100)`, is no variable). **Formulas** (§ Formulas) are written into the number entries' `formula` (added before `dependent` when the entry had none) before the renames of step 2 and this step, so they follow them. So are **dependencies** (§ Dependencies), after `quality-condition`.
7. **Label, description, icons** are replaced when the variant has its own. The icons the base contributes go through step 2, so an icon of `parameter-0` shows the variant's item.
8. **Entity settings** (§ Entity settings) are written after the parameters, so no parameter replaces them. Only the base's placeholders in them follow step 2.
9. **Excluded entities** (§ Excluded entities) are taken out last, with what refers to them, and the entries that only they used are unticked.
10. `version` stays the base's.

Substitution is by value, as in the game. So the warnings in § Warnings are the only places where a variant can surprise the user, and they are shown before export.

### Matching

The base can change in two ways: edited in the app, or replaced with a new string from the game (§ Updating the base). Re-exports from the game have no stable ids, so values find their parameter by these rules, in order, each parameter used at most once:

1. **Id parameters:** the same `id` (`parameter-3` stays `parameter-3`).
2. **Named parameters:** the same type and `name`, when exactly one parameter of the base has that name.
3. **Number parameters:** the same `number` and `formula` as when the value was set, when exactly one parameter fits.
4. **Fallback:** the same type at the same `index`, but only when the base has the same number of parameters of that type as when the value was set.

Dependent parameters are matched like the others. Variables, formulas and dependencies are matched as names are. Keys of settings values (`setting: true`) match settings values only, by rules 1 and 3, and keys of entries match entries only, so a parameter unticked in the base turns its value into an orphan rather than quietly moving it to the settings value it left behind; the user can assign it there. Names are matched by rules 1, 2 and 4, over the entries only: rule 3 would let a removed parameter's name move to another entry with the same number.

Anything else is an orphan. The variant shows it as "No longer in the base: Train Limit (was 3, set to 2)". The user can **assign** it to a parameter of the same type, which rewrites its key, or **remove** it. A value matched by rules 2–4 is quietly re-keyed on the next save of the variant.

### Settings values

The game writes only the entries the user touched in its parameter dialog (checked on the corpus: `provider_station.txt` lists 7 entries, while its settings hold 25 more signals and amounts). `variantTargets` (`targets.ts`) lists what else a variant can set, after the entries:

- **Ids:** names of signal and filter objects (with their `type`, items when absent), `recipe` strings and rich text tags in the settings (`settingSignals` in `fields.ts`), in the order they are found. A schedule interrupt's `name` is its title, not a signal. Placeholders and ids an entry names are left out.
- **Amounts:** whole-number amounts in the settings (the slots of § Resolving step 3), ascending. Amounts equal to a number entry's value are that entry (the game matches by value) and are left out.

They get indexes past the parameter list and keys with `setting: true`. They have no name, so they are listed under Other values, titled by their id or "Amount 50".

### Renaming

`names` gives parameters a name of the variant's own: the entry's `name` in the resolved blueprint, and the row's title. A sub-blueprint parent gets the name as it is (11 § Parameters). Settings values cannot be renamed: they have no entry. A name that matches no entry is an orphan, listed with Remove ("Train Limit (renamed to Wagons)").

`variables` gives number entries a formula variable of the variant's own (build step 7). Formulas read other entries by their variable (`wagon = stack*40`), so renaming `stack` to `iron_stack` turns that formula into `iron_stack*40`. This is what lets two variants of one station sit in one sub-blueprint parent with formulas that do not collide (11 § Parameters). An entry without a variable in the base can be given one in the definition, though the Parameters section only offers the field where the base has one (§ Not yet). A variable that matches no entry is an orphan ("Stack (variable iron_stack)").

### Formulas

`formulas` gives number entries a formula of the variant's own (build step 8): `stack*40` can be `stack*80` in one variant. It replaces the entry's `formula` and nothing else: the entry's `number` and its slots keep the base's literal (or the value the variant sets), and the game computes the new one on placement, as for any dependent (§ Resolving step 4). Use N works with the variant's formula. A later change to the base's formula does not reach a variant that has its own.

The definition stores a formula in the **base's** names, and resolving renames them, so it follows when the variant renames a variable or placeholder it reads. The Parameters section shows and takes formulas in the variant's names, and `formulaInBaseNames` (`resolve.ts`) turns what was typed back into the base's; a name the variant did not rename is kept as typed. So the base's old name of a renamed variable can be typed too, and is shown as the new one.

A formula the editor cannot parse (`min(stack,100)`) is kept with a warning, not refused, since the game may read more than the editor does. A formula that matches no entry is an orphan ("Wagon (formula stack*80)").

### Dependencies

`relations` gives id entries a dependency of the variant's own (build step 10): another kind, another parameter, or none (`null`). `of` is the other entry's `id` in the **base**, so it follows when the variant renames that placeholder, and names the value when the variant fills it in, as the base's dependencies do. The code is `relations.ts`.

The Parameters section offers the six kinds and, as the game does, only id parameters above the entry (`relationTargets`). The definition can still name one that is not above it after the base changed; that is a warning. A dependency that matches no entry is an orphan ("parameter-6 (product of parameter-0)").

When the variant fills in the recipe, the entries that depend on it stay parameters that name the filled-in recipe, with a warning, since it was not checked what the game then does (§ Open questions). In a sub-blueprint instance with own parameters the editor works them out (11 § Own parameters).

### Entity settings

`entities` gives single entities settings of the variant's own (build step 9): two variants of one station can have different station names, or one a higher priority, without a parameter for it.

- **What can be set:** every key of an entity except `entity_number`, `name`, `position`, `direction`, `orientation` and `mirror`. So also its quality, its modules and other item requests.
- **They are set with the entity's ordinary forms** and Raw JSON (§ Editing a variant). `captureSettings` (`capture.ts`) compares the edited entity with what the variant would inherit, and stores the difference. A setting set back to the inherited value is dropped, so it follows the base again.
- **Each setting is stored apart**, so the entity's other settings still follow the base: plain objects (`control_behavior`, a condition) are followed into their keys. Lists (filters, request sections, item requests, display messages), signals (an object with a `name`) and colours are one value: once a variant changes one filter, later changes to the base's list do not reach that entity.
- **Parameters do not change them.** A train limit of 3 typed in the variant stays 3, also when the base's 3 is a parameter that the variant sets to 2. The exception is placeholders, so a name can be given before or after the parameter is set: `[item=parameter-0] North` becomes `[item=iron-plate] North` once the variant fills `parameter-0` in. What the variant filled in is typed as shown (`[item=iron-plate] North`) and stored as the placeholder when the base's setting uses that placeholder, so it follows a later change of the parameter. It is stored as typed where the base's setting has no such placeholder, or when the placeholder would not give exactly what was typed (another quality, say).
- **Schedules are not changed:** a train in the same blueprint that goes to the station keeps the base's name for it, as when a station is renamed in an ordinary blueprint (05).

**Finding the entity again** (`entities.ts`). A string exported from the game again can have every entity renumbered and shifted, so entity numbers are not used. Rules, in order, each entity used at most once:

1. The same prototype, position and settings (by `hash`, over all keys but `entity_number` and `position`, in any key order).
2. Moved: the only entity of the prototype with those settings, unless others had them too when it was set (`shared`).
3. Changed in the base: the same prototype and position.
4. Both: the only entity of the prototype, if it was the only one then (`only`).

Anything else is an orphan: kept, skipped and listed, never guessed, since a name on the wrong station sends trains to the wrong place. One case can still go wrong: when a row of entities with the same settings shifts so that one lands where another was, rule 1 takes it for that one. Keys are refreshed on the next save of the variant, as for values.

### Excluded entities

`excluded` lists entities of the base that the variant leaves out (build step 11, asked by the user on 2026-12-17): a station variant without its fuel inserter, say.

- **Each one is found again** with the key and the rules of own entity settings (§ Entity settings), matched apart from them, so an entity can be excluded and have own settings at once. Its own settings stay in the definition and apply again when it is included again.
- **An exclusion whose entity is gone is an orphan:** kept, skipped and listed with Remove, never guessed. Its entity, if it is still in the base but changed beyond the rules, is in the variant again, and the orphan warning says so. Including an entity again is refused while an orphan exclusion would then match it and exclude it instead (`excludedTakeover`: "The exclusion of “steel-chest at 0, 0”, which is no longer in the base, would take its place. Remove it first."), as for own settings (from review).
- **Taking them out** (§ Resolving step 9, `applyExcluded` in `excluded.ts`): the entities go, and so do the wires, train schedule locomotives and stock connections that name them, as with Delete (05 § Entity commands). What is left is numbered 1..n in order, with its references remapped, as Export does (05 § Export), so a book export and a sub-blueprint parent get the numbers the game expects. Tiles stay.
- **Unticking.** An entry that is asked before step 9 and that the kept entities no longer use after it is unticked: an id entry (`parameter: false`) whose `id` no setting names any more (`settingSignals`; icons count), and a number entry (`"not-parametrised": true`) whose value no amount holds any more (`numberSlotValues`). An entry that an entry still asked reads (a formula's variable or `pN_` variable, or a dependency; a formula the editor cannot read, such as `min(lim,100)`, reads every name it mentions) stays asked, and that is worked out until nothing changes. An entry the base's own settings did not use is left as it is. Each unticked entry is reported (`unused`: "Train Limit is used only by excluded entities, so the game no longer asks for it.").
- **Warnings** look only at the kept entities: a use of a parameter in an excluded entity (an item filter, say) is no evidence for a wrong-kind warning (from review).
- **What the result also gives:** for each entity of the resolved blueprint, the index of its base entity (`baseIndexes`), and the excluded entities as they would have been resolved, with their base index (`excludedEntities`), so the canvas can draw them faded. When nothing is excluded, `baseIndexes` is every index in order and the blueprint is as before.
- At most 1,000 exclusions (`MAX_VARIANT_ENTITIES`).

### Warnings

Shown in the variant's panel and in the export dialog. None of them block the export (05 § Principles).

- **Shared value:** the game would treat two things as one:
  - after substitution, two asked number parameters with different base values have the same value ("Train Limit and Priority Step are both 8; the game will change them together");
  - a set value equals a setting that is no asked parameter's value (unticked entries count as settings);
  - a set parameter's base value is shared with other number parameters, dependent ones too, which change with it;
  - a settings amount is set to an asked parameter's value ("Amount 50 is now 3, the same as Train Limit; the game will change them together");
  - two set parameters share a base value but want different values (§ Resolving step 3).
- **Wrong kind** (needs game data): an id value of the wrong kind for its references, for example a fluid for a parameter used as a recipe or an inserter filter.
- **Quality condition** (needs game data): the value's quality fails the entry's `quality-condition`.
- **Ingredients:** parameters that are an ingredient or a product of an id parameter the variant fills in, and are still asked after resolving ("Ingredient 1 is an ingredient of Recipe, which this variant fills in. Check in game that the game still asks for it.").
- **Not a number:** a number parameter whose base `number` is not a whole number is left as it is.
- **Orphans**, as above, values, names, entity settings and exclusions ("No longer in the base: Train Limit (renamed to Wagons).", "No longer in the base: train-stop at 3, 5 (station: Iron North).", "No longer in the base: inserter at 3, 5 (excluded).").
- **Unused:** an entry unticked because only excluded entities used it (§ Excluded entities).
- **Entity settings:** an own setting holds an amount the inherited one did not, equal to an asked parameter's value (`shared-value`: "train-stop at 3, 5: priority is 8, the same as Priority Step; the game will change them together."), or a placeholder no entry of the resolved blueprint has (`placeholder`).
- **Same placeholder:** a rename leaves two asked entries on one placeholder ("Provide and Fuel both use parameter-1; the game will ask for it once.").
- **Same variable:** two number entries have one variable after resolving ("Stack and Wagon both have the variable wagon; formulas cannot tell them apart.").
- **Formula:** a formula of the variant's own reads a variable no entry has ("The formula of Wagon reads stak, which is no parameter's variable."), or the editor cannot read it ("Check in game that it works."). The base's own formulas are not checked.
- **Dependency:** a dependency of the variant's own names an id that no entry above it has ("Plate is set to ingredient of parameter-5, which is no parameter above it, so the game cannot work it out.").

Warnings are `{ kind, message }` (`variantWarnings` in `warnings.ts`), with `kind` one of `orphan`, `shared-value`, `wrong-kind`, `quality`, `ingredient-of`, `bad-number`, `same-placeholder`, `same-variable`, `formula`, `relation`, `placeholder`, `unused`.

## Library

Variants are library entries (08), stored with their base.

```
userData/library/
  entries/<id>.variant.json    the VariantDef
  entries/<id>.history.json    the variant's undo history, as for any entry (08 § Undo history)
```

- `EntryMeta.kind` gains `variant`, with `base: id` on the entry (`base` only on variants). A variant has no `.txt`. Its `title` is the name given in the New variant dialog. `LIBRARY_VERSION` stays 1: older index files read as before.
- **Index rules** (`sanitizeLibraryIndex`): a variant whose base is missing or is not a blueprint is dropped, `base` is removed from anything that is not a variant, and a variant's `folder` is always its base's.
- **Calls:** `createVariant({ base, title })` (an empty definition), `readVariant(id)` (`{ variant, history, base: { id, title, string } }`, so the renderer resolves it from the saved base in one call), `updateVariant(id, { variant, description?, history? })`. Main checks the definition with Zod and the 64 KB limit, and refuses one whose `base` is not the entry's. `read` and `update` refuse a variant, and `update` refuses to turn a base with variants into anything but a blueprint. A broken `.variant.json` is reported ("The variant file of "Iron" could not be read."), and the entry is kept.
- **Panel:** a variant is listed under its base as a child row (indented, with a "V" variant badge), by title. A base with variants has an arrow that expands and collapses them (open state per session, like folders). Variants move with their base: dragging the base moves them, and a variant cannot be dragged. Search matches variant titles and their base's title and folder, and shows them with "folder › base" as their path. Test ids: `library-variant` (with `data-id`), `library-variants-toggle`, `library-new-variant`, `library-detach-variant`.
- **New variant:** from a blueprint entry's hover buttons, or (build step 4) the **New variant** button in a library document's Parameters section, which also has **Export with variants** once the base has a variant (§ Export). A dialog asks for the variant's name, prefilled with the base's title (decided by the user on 2026-12-07). The name is the entry's `title` only: the variant's label still follows the base until the variant sets its own. It creates an empty definition (everything inherited), shows it under its base, and opens it. Test ids: `new-variant-dialog`, `new-variant-name`, `new-variant-submit`.
- **Deleting the base** deletes its variants too, also when its folder is deleted. The confirmation names how many ("Delete "Unloader" and its 2 variants from the library?"), and from build step S3 on how many blueprints use the base or its variants as sub-blueprints (11 § Library). A variant can be deleted alone.
- **Detach variant** (hover button on a variant): saves the resolved blueprint as a new ordinary entry with the variant's title in the base's folder. The variant is kept.
- **Save as new** (`Ctrl+Shift+S`) on a variant document is refused with "A variant is saved with its base. To make it a blueprint of its own, use Detach variant in the library."
- A variant's `updatedAt` is the time of its own last save. For sub-blueprints, what counts is a hash of the resolved blueprint (11 § Out of date), so a change to the base also counts as a change to its variants.
- Limits: 1,000 variants per base, 64 KB per definition.

## Editing a variant

Opening a variant opens a document tab whose canvas shows the resolved blueprint.

- **The document** holds the definition in `links.variant` and its saved base (`OpenDocument.base`: id, title, envelope). Its envelope is derived: `resolveEnvelope(base, variant)`, worked out on open and again after every command, undo and redo, and set outside the history, so the history holds only `links` patches and a later change to the base never breaks undo. The tab shows the entry's title.
- **The canvas is read-only.** Entity tools, paste and the palette are off (a tool in hand is dropped), with "This is a variant of Unloader. Settings you change and entities you exclude are its own; edit the base to add or move entities. [Open base]" in a bar above the canvas (`variant-bar`, `variant-open-base`). The store refuses every command that is neither a state command, an entity setting (below) nor Delete (which excludes, below) with "This is a variant: change its parameters or entity settings, or edit the base", so shortcuts cannot change it either. Accepted agent proposals change only the definition (§ Agent access).
- **Excluding entities** (§ Excluded entities, build step 11). Delete, or **Exclude from variant** in the inspector of a selection (`variant-exclude`), runs `excludeVariantEntities`: the store turns `deleteEntities` on a variant document into it, with the selected entities' keys (`excludeArgs` in `documents.ts`). The excluded entities are drawn faded under the others, with no wires (`Scene.setExcluded`); the canvas carries their count as `data-excluded`. A click on a faded entity picks it (`excludedPick`, base indexes; Shift or Ctrl adds or toggles), which clears the selection, and the inspector then shows "N excluded entities" with **Include again** (`variant-include-picked`). Picking an entity of the blueprint clears the pick. With nothing selected, **Excluded entities (N)** (`variant-excluded`) lists them in base order (`variant-excluded-row`): a click picks it (`variant-excluded-select`), × includes it again (`variant-include`). Orphans are listed with Remove (`variant-excluded-orphan`, `variant-excluded-orphan-remove`). The Parameters section marks an unticked entry "used only by excluded entities" (`parameter-unused-<index>`). The inspector shows the blueprint's own label, description, icons and grid disabled (`inspector-read-only`).
- **Entity forms and Raw JSON set the variant's own settings** (§ Entity settings, build step 9; they were disabled before), for one entity or a selection. The commands they run (`isSettingCommand`: `setEntityProperty`, `setQuality`, `setRecipe`, `setModules`, `setControlBehavior`, `replaceEntity`) run on a copy of the resolved blueprint (`ownSettings` in `src/core/edit/own-settings.ts`, shared with the agent's ops); what they changed goes into the definition with `setVariantEntities`, under the edit's own undo label and merge key, and the blueprint is resolved again. An edit that changes anything else (a position in Raw JSON), or that would make the definition larger than 64 KB, is refused. Above the forms of one entity are its own settings (`variant-entity-settings`, one `variant-entity-setting` each, with × `variant-entity-inherit` to follow the base again). With nothing selected, **Own entity settings (N)** (`variant-entities`) lists the entities that have them (`variant-entity-row`): a click selects the entity (`variant-entity-select`), × drops all its own settings (`variant-entity-inherit-all`). Orphans are listed with the others, with Remove (`variant-entity-orphan`, `variant-entity-orphan-remove`). Going back to the base is refused while an orphan would take the settings' place (`entityTakeover`), as for values.
- **The rest works as on any blueprint.** Selecting, analysis, the circuit debugger and diff all work on the resolved blueprint.
- **Its entry deleted** (with its base, say) while it is open: the document becomes an ordinary one holding the resolved blueprint, with an empty undo history, and its next Save asks for a title and folder (08 § Saving and opening).
- **Parameters section** (inspector, nothing selected; `src/renderer/panels/ParametersSection.tsx`, test id `parameters-section`): one row per base parameter, in base order (`parameter-row`, with `data-index` and `data-set`), built by `variantRows` (`src/core/variants/rows.ts`). Each row shows the name (or the id), whether it inherits or is set, and the variant's value (`parameter-value-<index>`). **An empty value inherits** the base's, which the empty field shows (the base number as the placeholder; "Inherit (asked in game)" for a placeholder id); entering a value sets it, and × (`parameter-inherit-<index>`) or clearing the field inherits again. This replaces a separate Inherit/Set toggle (changed in build step 4: an id value cannot be set before one is picked, so the toggle would have had an in-between state). Id values use the signal picker (03) over the placeholders `parameter-0` … `parameter-9` (which rename the parameter, § Resolving step 2), items, fluids, virtual signals and recipes (`parameterValueChoices`), with a quality select once set (placeholders too, build step 7); without game data they are read-only. Number values use a whole-number field (32-bit), dependent ones too. A dependent row shows its formula below the field (`parameter-formula-<index>`), as resolved (with renamed placeholders' variables), click-to-edit (`parameter-formula-text-<index>`, build step 8: a changed one says "was stack*40", and × (`parameter-formula-inherit-<index>`), clearing it or typing the base's goes back to it), "computed in game" or "set, computed in game", and, with game data, **Use N** (`parameter-use-computed-<index>`) to set the value its formula gives for the variant's other values (`computeDependents`, 11 § Parameters, on the variant resolved without its dependent values). A number row whose entry has a variable in the base or the variant shows it below the field, click-to-edit (`parameter-variable-<index>`: "var stack", and "was stack" once renamed; clearing it or typing the base's goes back to it). The name is click-to-edit (`parameter-name-<index>`, an `EditableText`): a new name renames the parameter (`setVariantName`), and clearing it or typing the base's name goes back to the base's (`clearVariantName`); a renamed row says "renamed from Train Limit". An id row that stays a placeholder has what it depends on below the value (`RelationField.tsx`, build step 10): a select of Independent and the six kinds (`parameter-relation-<index>`), and one of the id parameters above it (`parameter-relation-<index>-of`); a changed one says "was ingredient of parameter-0", and × (`parameter-relation-inherit-<index>`) or choosing the base's goes back to it. A first id parameter, with none above it, has no such field. Rows without a name in the base or the variant, settings values among them, are under **Other values (N)** (`variant-other-values`), collapsed unless one of them is set or has its own formula; the rows are rendered only while it is open. Settings value rows show their id or amount as the title and cannot be renamed. Orphans are listed below (`variant-orphan`) with Assign (a select of the parameters and settings values of their type, `orphan-assign`; not shown when there are none) and Remove (`orphan-remove`); name orphans with Remove (`variant-name-orphan`, `variant-name-orphan-remove`), and variable, formula and dependency orphans likewise (`variant-variable-orphan`, `variant-variable-orphan-remove`, `variant-formula-orphan`, `variant-formula-orphan-remove`, `variant-relation-orphan`, `variant-relation-orphan-remove`). Inherit is refused when an orphan would then match the parameter by a looser rule and take its place (two parameters shared a base number and one was removed): "“Wagons” is no longer in the base but would take Train Limit's place. Assign or remove it first." (`inheritBlocker` in `rows.ts`). Going back to the base's name, variable or formula is refused in the same way when such an orphan would take its place (`inheritBlocker` with `entries: true`, which matches as names do; build step 7, from review). Label, description and icons each have an "Own …" checkbox (`variant-own-label`, `variant-own-description`, `variant-own-icons`): ticking it starts from the base's (resolved) value, unticking inherits again (`variant-meta`). The warnings of § Warnings follow (`variant-warnings`), with the checks that need game data when it is loaded.
- **In an ordinary blueprint** the section edits the blueprint's own parameters (05 § Parameters; read-only until 2026-12-14), and a library blueprint gets **New variant** (`parameters-new-variant`), which opens the New variant dialog.
- **Commands.** Changes are state commands in `src/core/edit/variant.ts`, so they are undo steps and make the document dirty like any edit (05). They change `links.variant` in the edit state (§ Edit state). After each one, the store resolves the blueprint again. The UI matches values to parameters and passes positions in `values` (`at`); the commands only check that the definition and the value exist:
  - `setVariantValue({ value, at?, title })`: sets a value (with the key `keyOf` gives its parameter), replacing the one at `at`. Typing into a number field merges into one step.
  - `clearVariantValue({ at, title, orphan? })`: Inherit, or Remove for an orphan ("Remove Train Limit").
  - `assignOrphan({ at, key, replace?, title })`: rewrites an orphan's key; the value the parameter had (`replace`) is removed.
  - `setVariantName({ name, at?, title })`: renames a parameter (trimmed; empty or over 500 characters is refused), replacing the name at `at`. `names` is added after `values` when it is new.
  - `clearVariantName({ at, title, orphan? })`: the base's name again, or Remove for a name orphan; an empty `names` is dropped.
  - `setVariantVariable({ variable, at?, title })` and `clearVariantVariable({ at, title, orphan? })`: the same for formula variables (trimmed; a name formulas cannot read, or a game variable such as `p0_s`, is refused). `variables` goes after `names`.
  - `setVariantFormula({ formula, at?, title })` and `clearVariantFormula({ at, title, orphan? })`: the same for formulas (trimmed; empty or over 1,000 characters is refused). `formulas` goes after `variables`.
  - `setVariantRelation({ relation, at?, title })` and `clearVariantRelation({ at, title, orphan? })`: the same for dependencies (a parameter that depends on itself is refused). `relations` goes after `formulas`.
  - `setVariantEntities({ entities, label, mergeKey? })`: all own entity settings after an edit; the same ones add no undo step. `entities` goes after `relations`, and an empty one is dropped.
  - `clearVariantEntity({ at, setting?, title, orphan? })`: the base's setting again (an entity goes with its last one), all of the entity's without `setting`, or Remove for an orphan.
  - `excludeVariantEntities({ keys })`: excludes entities ("Exclude 2 entities"); keys already excluded are skipped, and an exclusion that excludes nothing new adds no undo step. More than 1,000 is refused. `excluded` goes after `entities`.
  - `includeVariantEntities({ at, orphan? })`: includes again the exclusions at those positions in `excluded` ("Include 2 entities"), or removes orphans ("Remove 1 exclusion"); an empty `excluded` is dropped.
  - `setVariantMeta({ field, value })`: label, description or icons; `undefined` inherits, icons `null` means none. A new key goes in the schema's order. A label over 10,000 or a description over 50,000 characters (the definition's limits) is refused when it is entered, not when the variant is saved.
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
  instances?: Instance[]                        // the blueprint's sub-blueprint instances (11)
}
```

- Existing commands keep working on a draft of the envelope, unchanged. Commands that change links are state commands (`defineStateCommand`), whose draft is the whole edit state (05 § Undo history). Patch paths gain the `envelope` or `links` prefix.
- History files on disk (08) move to `version: 2`. Version 1 files are read by prefixing every patch path with `envelope`.
- Links never go into the blueprint string. They are saved next to it in the library (this spec and 11).

## Export

- **Export** in a variant document exports the resolved blueprint, with the rules of 05 § Export (renumbering, game version stamp). The export dialog lists the warnings of § Warnings first (`export-warnings`), with the checks that need game data when it is loaded. Exporting a variant never marks it saved: it belongs to the library (05 § Undo history).
- **Export with variants** (a hover button on a blueprint entry that has variants, `library-export-variants`, and in a base document's Parameters section, `parameters-export-variants`; dialog `variant-book-dialog`): one blueprint book holding the base in slot 0 and each variant after it, in title order. The book is `{ blueprints, item: 'blueprint-book', label, active_index: 0, version }`, labelled with the base's label (the base entry's title when the base has none, so the book has a name in game) and carrying the base's version; it has no icons of its own. Each item is resolved and exported as above, and the dialog lists each variant's warnings first, prefixed with its title ("Iron: …"). A variant whose file cannot be read is left out, with a warning. The book is made from what is **saved** in the library, the base string and the variant files, as a variant follows only its saved base (§ Editing a variant): unsaved changes in open tabs are not included, and the dialog says so (decided in build step 5). `variantBook` in `src/core/variants/book.ts`, `exportWithVariants` in `store/library.ts`.
- Library entries are exported by opening them (08). A variant entry exports its resolved blueprint.

## Updating the base

A base is mostly changed in the game and pasted back. So library documents get **Replace from string…** (a toolbar button shown while a library document shows a blueprint, `replace-button`, and `Ctrl+Shift+V` there; the app has no document menu): a dialog (`replace-dialog`, `replace-text`, `replace-submit`, `replace-error`) decodes a single-blueprint string (1.1 strings are migrated first) and replaces the shown blueprint with it in one undo step (`replaceItem`, 05 § Entity commands, labelled "Replace from string"; `src/renderer/store/replace-actions.ts`). A book or planner string is refused ("Paste a single blueprint, not a book or a planner."), and so is a variant document. The label, description and icons of the new string are used, and so are its snapping settings. Saving then works as for any edit, and the variants follow the new base on their next resolve, re-matched by § Matching. `replaceItem` is a state command that also re-finds the replaced blueprint's sub-blueprint instances in the new string, so a parent edited in the game keeps its links; for an instance partly removed or changed in the game, the dialog asks whether to unmark it or re-add it in full (11 § Replacing the parent). On a variant document the store refuses any command that would change the envelope, state commands included. A whole folder is replaced from a book string the same way, each matched blueprint with this step (08 § Replacing a folder).

The Save of a base also checks its variants (`orphansOnSave` in `store/library.ts`, `newOrphans` in `resolve.ts`): each variant's values, its own entity settings (`newEntityOrphans`) and its exclusions (`newExcludedOrphans`) are matched against the saved base and against the document. A variant open in a tab is checked with the definition it holds, unsaved values included, since it is resolved again on the save. When a value that matched would become an orphan, a dialog says so before saving ("1 variant value no longer matches the base", listing "Iron unloader › Train Limit", "Iron unloader › train-stop at 3, 5" or "Iron unloader › inserter at 3, 5 (excluded)"; `orphan-save-dialog`, `orphan-save-list`), with Save anyway (`orphan-save-anyway`) and Cancel. Values that were orphans already are not listed again. A variant whose file cannot be read is listed as not checked, with the reason (`orphan-save-unchecked`), rather than passed over. The check is made on the document as it was when Save started: an edit, undo or redo before the save (while the variants are read, or while the dialog is open) runs the check again.

## Agent access

Read tools see a variant document's resolved blueprint like any other blueprint. The context block and `get_document_info` (`variant_of`) name the base, and the `variants` guide (07 § Guides) tells the agent what a variant can change and what needs the base.

The agent may propose the variant changes the user can make (user decision, 2026-12-22); nothing changes until the user accepts. `propose_edits` ops on a variant document (`src/core/agent/variant-ops.ts`) run the commands of § Editing a variant:

- **Parameters:** the parameter ops of 07 § Write tools, one family for both document kinds (user decision, 2026-12-23). `set_parameter { index, change }` runs `setVariantValue` (`value`, `number`), `setVariantName`, `setVariantVariable`, `setVariantFormula` or `setVariantRelation`. `clear_parameter { index, field }` (`value`, also for a number, `name`, `variable`, `formula`, `relation`) runs the matching `clearVariant…` command, and is refused on an ordinary blueprint. `index` is the entry's place in the base's list, which the resolved list shares. Formulas and dependencies are written with the names `get_parameters` shows and stored in the base's (`formulaInBaseNames`). As in the inspector, the base's own name, variable, formula or dependency goes back to following the base, and a clear is refused while an orphan would take over (`inheritBlocker`). An empty name, variable or formula is refused. `asked`, `add_parameter`, `remove_parameter` and `move_parameter` are refused (§ Not yet).
- **Entity settings:** `set_recipe`, `set_quality`, `set_modules` and `set_property` become the variant's own settings (`ownSettings`, then `setVariantEntities`). `clear_variant_entity { entities }` gives entities the base's settings again (`clearVariantEntity`).
- **Exclusions:** `delete` excludes entities (`excludeVariantEntities`), as Delete does. `include_entities { entities }` includes them again (`includeVariantEntities`).
- **Label, description and icons:** `set_variant_meta { field, value }` (`setVariantMeta`). `null` inherits; an empty text or list means none.
- Every other op, and `propose_import`, is refused with "This is a variant: change its parameters or entity settings, or edit the base". An op that would make the definition larger than 64 KB is refused too.

**Entity numbers.** Excluding entities numbers the resolved blueprint again (§ Excluded entities), so a number alone could name another entity after a `delete`. Decided by the user on 2026-12-23:

- All ops of one `propose_edits` call use the numbers from before that call: the open draft's, or the document's when no proposal is open. Each op is tied to its base entities when it is proposed (`pinVariantOps`, with the keys of § Entity settings), so a partial Accept, a user's edit or a new base meanwhile keeps the right ones. An op on an entity that is excluded by then is refused.
- `include_entities` names entities by their `entity_number` in the base, since they have none in the resolved blueprint. `get_document_info` lists the document's exclusions in `excluded` (`entity_number`, `name`, `position`), and a `delete` op's result gives those it made.
- A result's `entities` are the numbers of the op's entities in the whole draft.

**Draft and Accept.** The ops draft the definition, and the draft's blueprint is what it resolves to (`resolveEnvelope`), so `draft: true` reads and the canvas show the result. An op's `warnings` include the variant warnings (§ Warnings) it brought that still hold in the whole draft. Accept runs `applyAgentOps`, which changes only `links.variant`, as one undo step; the store resolves the blueprint again. The card names the changes as their commands do ("Set Train limit", "Exclude 2 entities").

## Implementation layout

- `src/core/variants/`: `types.ts` (the definition and its Zod schema, `parametersOf`, `keyOf`, `readVariantDef`, `isVariableName`), `fields.ts` (`replaceIds`, `replaceRichText`, `replaceNumbers`, `numberSlotValues`, `settingSignals`; `renameFormulaPlaceholders` and `renameFormulaVariables` for formulas), `targets.ts` (`variantTargets`, § Settings values), `match.ts` (§ Matching), `resolve.ts` (`resolveVariant`, `formulaInBaseNames`, `newOrphans`), `rows.ts` (`variantRows`, `parameterTitle`, `orphanText`), `warnings.ts`
- `src/core/variants/relations.ts`: the dependency kinds, reading one from an entry, their texts, and the ingredient or product one stands for (`relatedSignal`)
- `src/core/variants/entities.ts` (finding entities again, `applyEntities`, `entityRows`, `newEntityOrphans`) and `capture.ts` (`captureSettings`): § Entity settings
- `src/core/variants/excluded.ts` (`applyExcluded`, `unusedEntries`, `excludedRows`, `excludeKeys`, `newExcludedOrphans`): § Excluded entities. `src/renderer/panels/VariantExcluded.tsx`, `store/excluded-view.ts` (the faded parts) and `Scene.setExcluded`
- `src/core/edit/variant.ts`: the variant commands. `parameterValueChoices` in `choices.ts`. `src/core/edit/` changes for the edit state (§ Edit state)
- `src/core/agent/variant-ops.ts`: the agent's ops on a variant (§ Agent access)
- `src/core/variants/file.ts`: `emptyVariant`, `variantFile`, `readVariantFile` (64 KB). `resolveEnvelope` in `resolve.ts`. `src/core/variants/book.ts`: `variantBook` (Export with variants)
- `src/core/library/`: the `variant` kind, `base`, `variantsOf`, `entryPath`. `src/main/library/`: storage, with new `LibraryCall` names (`createVariant`, `readVariant`, `updateVariant`)
- `src/renderer/store/documents.ts` (`openVariant`, `rebaseVariants`, the read-only check), `store/library.ts` (`newVariant`, `detachVariant`, saving a variant), variant rows in `LibraryPanel.tsx`, `components/NewVariantDialog.tsx`, `components/VariantBar.tsx`, `src/renderer/panels/ParametersSection.tsx`, `src/renderer/panels/VariantEntities.tsx`, `store/replace-actions.ts`, `components/ReplaceDialog.tsx` and `components/OrphanSaveDialog.tsx`; `components/ExportDialog.tsx` (`ExportBody`, shared with `components/VariantBookDialog.tsx`)

## Testing

- **Resolve** on `provider_station.txt` and `quality_assembler.txt`: the id parameter filled everywhere (station names included), number parameters, dependents kept, icons, and no other field changed. Every corpus blueprint with no values set resolves to exactly itself (`tests/unit/variants-corpus.test.ts`).
- **Amounts only:** for every corpus blueprint, a number parameter made of its most common amount changes exactly the amounts holding that value, and never a position, entity number, name, wire, tile, index, mode, id or colour.
- **Round trip:** resolving number values and then their base values again gives back the base exactly.
- **Matching:** renumbered, renamed, reordered, added and removed parameters, with the expected orphans (`src/core/variants/variants.test.ts`).
- **Build step 11:** excluding, finding again, orphans, wires, schedules and stock connections dropped, renumbering, unticking (with formulas and dependencies that keep an entry asked), own settings of an excluded entity, and every corpus blueprint with one entity excluded still decodes, encodes and has no reference to a missing entity (`src/core/variants/excluded.test.ts`, `tests/unit/variants-corpus.test.ts`); capturing settings with exclusions before the entity (`excluded.test.ts`); the commands (`variant.test.ts`); Delete on a variant document (`variant-docs.test.ts`); excluding with Delete, the faded entity picked and included again, and the export without it (`tests/e2e/variants.spec.ts`).
- **Build step 10:** each kind through export, a rename and a fill; own dependencies set, dropped, orphaned and warned about (`tests/unit/parameter-relations.test.ts`); the commands (`variant.test.ts`); changing them in the app, in the export (`tests/e2e/variants.spec.ts`).
- **Build step 9:** capturing, resolving, matching, parameters and warnings of own entity settings (`src/core/variants/entities.test.ts`); one on every corpus blueprint changes nothing else (`variants-corpus.test.ts`); the commands (`variant.test.ts`); the store (`variant-docs.test.ts`); a station's own name kept over a changed base (`tests/e2e/variants.spec.ts`).
- **Build step 8:** formulas replaced, following renamed variables and placeholders, typed in the variant's names, kept over a changed base, orphaned and warned about (`tests/unit/variants-formulas.test.ts`); the formula commands (`variant.test.ts`); changing a formula in the app (`tests/e2e/variants.spec.ts`).
- **Build step 7:** a quality on a placeholder value and on a fill, over the references' own and into the condition (`variants.test.ts`); `not-parametrised`; variables renamed, swapped, added, orphaned and shared, on `updated_provider_station.txt` (`tests/unit/variants-variables.test.ts`); the variable commands (`variant.test.ts`); renaming a variable in the app (`tests/e2e/variants.spec.ts`).
- **Build step 6:** placeholder values (kind and quality kept, formula variables renamed, swaps in one pass, no chain into a fill, `ingredient-of`, the same-placeholder warning), set dependents, settings values (listing, setting, keys kept apart from entries, hidden rows), names and name orphans (`variants.test.ts`); the name commands (`variant.test.ts`); renaming, a set dependent and Other values in the app (`tests/e2e/variants.spec.ts`).
- **Agent ops:** each change and clear, refusals, own settings, exclusions, numbering, meta and undo (`src/core/agent/variant-ops.test.ts`); pinning over calls and a partial Accept (`src/renderer/store/proposals.test.ts`); a value and an exclusion proposed and accepted in the app (`tests/e2e/agent-variant.spec.ts`).
- **Commands:** each variant command, undo and redo, merging, and refusals (`src/core/edit/variant.test.ts`). Replace from string (`src/renderer/store/replace-actions.test.ts`).
- **Export with variants:** the book's layout, slot order, label and version, the items resolved, and the warnings named by variant (`variantBook` in `src/core/variants/variants.test.ts`).
- **Library:** create, save, reopen, delete with the base, detach. History version 1 files still load (`src/main/library/store.test.ts`, `src/core/library/index.test.ts`, `src/renderer/store/variant-docs.test.ts`, `tests/e2e/variants.spec.ts`).
- **E2E:** create a variant of a parametrised blueprint from its Parameters section, set a value and save, replace the base from a string, confirm the orphan on Save, and see the variant follow it and list the orphan. Export a variant with its warnings, and Export with variants from the library and from the base's Parameters section (`tests/e2e/variants.spec.ts`).

## Build order

Each step is one PR:

1. The edit state (`EditState`, history file version 2) with no new features: a pure refactor, with the corpus undo test still passing.
2. Core: the definition, `fields.ts`, matching, resolving and warnings, with unit tests.
3. Library storage and the panel rows. Opening a variant as a read-only document.
4. The Parameters section, the variant commands, and Replace from string.
5. Export of a variant, and Export with variants.
6. Placeholder values, set dependents, settings values with Other values, and names (asked 2026-12-08).
7. Qualities on placeholder values, qualities that replace the references', `not-parametrised`, and formula variables (asked 2026-12-08).
8. Formulas (asked 2026-12-13).
9. Entity settings (asked 2026-12-13).
10. Dependencies (asked 2026-12-14).
11. Excluded entities (asked 2026-12-17).

## Not yet

- Variants of variants.
- Setting a parameter's "ask in game" flag in a variant, or turning a settings value into a parameter.
- Giving a variable, in the Parameters section, to a number entry that has none in the base (the definition allows it).
- Giving a formula, in the Parameters section, to a plain number entry (#150).
- Setting a reference back to normal quality over a base's other quality (the picker leaves `normal` out, so the references keep theirs).
- Assigning orphaned entity settings to another entity (they can only be removed), and marking entities with own settings on the canvas.
- Agent: settings values and qualities, and reading which values are the variant's own (#233).

## Open questions

- Answered in game on 2026-12-07: id parameters cannot be pre-filled (hence the decision to fill id values in), every number setting holding the value is replaced, and the formula variables (§ Background).
- **(verify)** Whether `pN_t` (crafting time) is in seconds or ticks (#165).
- **(verify)** What the game asks for when an `ingredient-of` (or `product-of`, …) parameter's recipe parameter has been filled in (the variant points the entry at the filled recipe, and warns) (#165).
- **(verify)** Whether the game fills `[item=parameter-0]` in a blueprint's own label and description on placement. Variants leave them as they are for now (#165).
