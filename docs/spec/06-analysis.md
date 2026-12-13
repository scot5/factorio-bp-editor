# 06 — Analysis

All analysis lives in `src/core/analysis` as pure functions of `(blueprint, PrototypeDb, AnalysisSettings) → result`. It runs in a Web Worker so the UI stays responsive, and recomputes after each edit (debounced, incremental where cheap).

```ts
interface AnalysisSettings {
  planet?: string;                 // affects surface conditions and some recipes
  research?: { beltStackSize?: number; inserterCapacityBonus?: number; bulkInserterCapacityBonus?: number };  // § 3
  assumeFullBeacons?: boolean;
  timeUnit: 'second' | 'minute' | 'hour';
}
```

## Reports

### 1. Inventory

- Count entities by name and quality.
- Count tiles by name.
- **Bill of materials**: the items needed to build the blueprint (entity → placing item, plus modules and fuel from insert plans, plus tiles). Optionally expanded to raw resources through the recipe tree. Copyable as text and as a "request" blueprint for constant combinators.
- Footprint: bounding box size and the number of tiles occupied.

**Implemented in M4 PR 1** (`src/core/analysis/inventory.ts`):

- Entity rows are per name and quality (`normal` counts as no quality), with the entity indexes, so a row can select its entities.
- **Placing item:** the prototype's `placeable_by` (with its count), else an item whose `place_result` is the entity; when several items place one entity, the item with the same name wins, then the first by name. Entities the DB knows but no item places are listed separately ("No placing item"). An entity's quality carries over to its item.
- **Insert plans:** each plan adds `id.name` (with `id.quality`): the sum of its `in_inventory` slot counts (`count` defaults to 1) plus `grid_count`. 1.1 strings are migrated to insert plans on import, so the 1.1 item map is not read here.
- **Tiles** use `tileItems` (see 03 § Analysis fields and display names), so `hazard-concrete-left` and `-right` both count as `hazard-concrete`.
- **Without game data,** or for a prototype the DB does not know (mods), the entity or tile name stands in for its item. Those rows are marked `guessed` and shown dimmed with a note.
- **Footprint:** width and height of the bounds rounded out to whole tiles, and the number of distinct tiles covered by entity footprints or tiles.
- **Copy** writes `count × display name (quality)` lines. The constant combinator "request" blueprint and the raw-resource expansion are not built yet.
- **Worker:** `src/renderer/analysis/analysis.worker.ts` runs `analyse()`; the DB is sent once per change, then one message per analysis. `store/analysis.ts` keeps only the latest result and runs whenever the active blueprint or the game data changes. Edits in quick succession (a drag, a brush stroke) are coalesced: a run within 150 ms of the last request waits until then and analyses only the newest blueprint (`DEBOUNCE_MS`), while a single edit after a pause, a cleared blueprint and new game data run at once. Until a waiting run starts, the store keeps the previous blueprint with its result, so the panel shows it as out of date and nothing takes it for the new one's. The slowest corpus blueprint takes about 12 ms.
- **UI:** the right sidebar has Inspector and Analysis tabs. The Analysis tab shows the Validation report (§ 6), the Inventory report (summary, bill of materials, entities and tiles), then Production, Logistics and Power, with game icons and display names, in collapsible sections (04 § Side panel; Entities and Tiles start collapsed). Clicking a row selects its entities (04 § Interaction).

### 2. Production

- For each crafting machine: recipe, effective crafting speed (base × quality × modules × beacons), productivity, and cycles/sec.
- Totals: items and fluids **produced** and **consumed** per time unit, and the **net** balance. A negative net means the blueprint needs inputs. A positive net is the output.
- Mining drills: output rate from resource category and mining speed. Shows "depends on resource patch" when it cannot tell.
- Space Age specifics: recipes with surface conditions, spoilage (show a warning only), and the extra productivity of foundry, EM plant and biochamber.
- **Ratio check**: for each internal item flow, compare producers against consumers and flag machines that are over- or under-supplied.

This is steady-state rate math. It does **not** trace which belt carries what. Belt-level flow tracing is a stretch goal (overlay "belt flow" in [04](04-visualization.md)).

**Implemented in M4 plan step 3** (`src/core/analysis/production.ts`; fields in 03 § Production fields):

- **Needs game data.** Without a DB, `AnalysisResult.production` is `null` and the panel says "Requires game data". Rates are per second in the report; the panel shows them per second, minute (default) or hour (`AnalysisSettings.timeUnit`, a picker in the section).
- **Crafting machines** (assembling machines, furnaces, rocket silo): the recipe is the prototype's `fixed_recipe`, else the blueprint's `recipe`. Speed = `crafting_speed` × quality `crafting_machine_speed` × max(0.2, 1 + speed effect); crafts per second = speed / recipe `energy_required`. Productivity = the productivity effect clamped to 0 … `maximum_productivity`, and 0 when the recipe does not `allow_productivity` (this also drops the foundry's, EM plant's and biochamber's base +50 %). Effects come from `entityEffects` (modules, beacons, base effect; see § 4).
- **Products per craft:** `probability × (amount + extra + (max(0, amount − ignored_by_productivity) + extra) × productivity)`, extra = `extra_count_fraction`. Ingredients are used at their amount.
- **Furnaces** have no recipe in blueprints, and a **mining drill's** resource depends on the patch under it. They are listed under "No rate" until the user picks what to assume per entity name (`AnalysisSettings.assume`): a furnace offers the visible recipes of its categories (recyclers: only scrap recycling, since the other recycling recipes are hidden), a drill the finite resources of its categories that yield items. A drill whose only resources are fluids or infinite (pumpjack) shows "output depends on the patch". Assumed rows are marked "(assumed)" and shown dimmed. Assembling machines with no recipe, `parameter-N` placeholder recipes and recipes the DB does not know are listed there too, without a choice.
- **Drills:** speed = `mining_speed` × max(0.2, 1 + speed) (quality does not change it, see 03); cycles per second = speed / `mining_time`; products × (1 + productivity, not capped). A required fluid is used at `fluid_amount / 10` per cycle (uranium: 1 sulfuric acid per ore, as the wiki states; unverified in game).
- **Quality:** a machine's `recipe_quality` is the quality of its item ingredients and products (quality rolls from quality modules are not modelled). Flows are kept per item or fluid and quality; fluids have none.
- **Catalysts:** an item a machine both uses and makes counts by its net amount for that machine, as the game's statistics do with `ignored_by_stats`: a crusher only uses 0.7 chunks per craft, kovarex makes 1 U-235.
- **Flows** are shown as **Outputs** (net > 0), **Inputs** (net < 0) and **Balanced** (made and used at the same rate, within 10⁻⁶). Each row selects its producers (outputs, balanced) or consumers (inputs). Items that spoil are marked "(spoils)".
- **Ratio check:** for each flow both made and used inside the blueprint, supply = made / used. Below 99 % it is listed under **Under-supplied** (selects the consumers), above 101 % under **Surplus** (selects the producers).
- **Surface conditions:** recipes whose `surface_conditions` the surface fails are listed under "Surface conditions not met", with the surface's value. The surface is the one the Power section's picker sets (Auto: the Nauvis orbit for a detected space platform, else Nauvis); its properties are the `surface-property` defaults overlaid with the planet's or the platform's own.
- **Machine rows** are per machine name, quality, recipe (or resource) and recipe quality, with the summed crafts per second and the mean speed and productivity. A recipe run by more than one machine type names the machine in its label.
- **Measured:** the production report takes about 3 ms on the 16,937-entity Step 7 of the rocket book (furnace and drill options are computed once per entity name per run).
- **Not done:** labs and research, boilers, offshore pumps and other fluid producers outside recipes, agricultural towers, asteroid collectors, quality output distributions, research productivity bonuses, burner fuel consumption, and spoilage beyond the marker.

### 3. Logistics

- Belt throughput per belt tier, taking belt stacking into account (Space Age stack inserters, research `beltStackSize`).
- Inserter throughput estimates (by type, quality and stack bonus), compared against the machines they feed. Flags inserters that limit a machine.
- Undergrounds: max distance check. Splitters: priority and filter summary.
- Fluid: pipe segment lengths and pump counts. A simple flow-limit estimate per segment.

**Implemented in M4 plan step 5** (`src/core/analysis/logistics.ts`; fields in 03 § Logistics fields):

- **Needs game data.** Without a DB, `AnalysisResult.logistics` is `null` and the panel says "Requires game data". Belt and inserter figures are per second, as the game shows them, whatever the production time unit.
- **Research** (`AnalysisSettings.research`, three pickers at the top of the section): `beltStackSize` 1–4 (1 + the `belt-stack-size-bonus` research effects: the stack inserter technology and the two transport belt capacity levels), `inserterCapacityBonus` (`inserter-stack-size-bonus`, 0–3) and `bulkInserterCapacityBonus` (`bulk-inserter-capacity-bonus`, 0–11). Defaults: stack 1, +0, +1, since researching bulk inserters already gives +1. The levels are saved in `settings.json` (`research`, through `ui:get-research` / `ui:set-research`; `sanitizeResearch` keeps only whole levels in range) and loaded at startup; a level picked before the load finishes wins.
- **Belts:** one row per belt-like prototype (belts, undergrounds, splitters, loaders, linked belts), slowest first: `speed` (tiles per tick) × 60 × 8 items per tile (4 per lane) × belt stack size. Quality does not change belt speed.
- **Inserters:** one row per name, quality and hand size. Hand size = 1 + `stack_size_bonus` + the bulk or regular capacity research, capped by the blueprint's `override_stack_size` (stack inserter: 1 + 4 + 1 = 6; bulk at max research 12; both as in the wiki's capacity table). Swing time = 2 × (the ticks the arm needs strictly below half a turn) = 2 × (⌈0.5 / rotation speed⌉ − 1), with the rotation speed × the quality's `inserter_speed`. This fits the wiki's chest-to-chest table (inserter 70 ticks, long-handed 48, fast and bulk 24); the wiki gives no formula. Throughput = hand size × swings per second, **chest to chest**: the best case. From belts inserters are slower, and extension speed is ignored.
- **Limited by inserters:** an inserter serves the machine under its drop position (input) and the machine under its pickup position (output): the prototype's `insert_position` / `pickup_position`, given for the north-facing inserter and turned with its direction. A north-facing inserter picks up north of it and drops south; the corpus confirms it (chests feed rocket silos, belts feed boilers, asteroid collectors feed belts, never the other way). Machines are those with a production rate (§ 2, so assumed furnaces and drills too). Per machine and side, the items per second it uses (item ingredients × crafts per second) or makes (item products, with productivity) are compared with the sum of its inserters' chest-to-chest throughput. Below 99 % it is listed, grouped per machine name, quality and side, with the worst machine's figures (`2.57 of 12/s`) and every machine and inserter involved. Sides without inserters (loaders, direct drill output) are not checked. The list is not a warning: rates assume machines run at full speed, and a mall's machines almost never do (the 1.1 mall has 7 rows. On Step 7 of the rocket book, 102 assembling machine 2s are short on input at default research and 11 at inserter bonus +2).
- **Undergrounds:** the distance check stays in validation (§ 6). The pairing (`src/core/analysis/undergrounds.ts`) is shared with the fluid segments.
- **Splitters:** grouped by name, `input_priority`, `output_priority` and `filter` (`{ name, quality, comparator }`; normal quality counts as none), plain ones first.
- **Fluid segments:** pipes, pipes to ground, storage tanks and infinity pipes joined by matching fluid connections (the sprite join rule, for any entity size: `joinedNeighbours` in `src/core/sprites/shapes.ts`) and by pipe-to-ground pairs within `max_distance`. Pumps and machines sit between segments. Each segment lists its size, its tanks, the longer side of its box in tiles, and the pumps joined to it with the fastest one's rate: `pumping_speed` × 60 × the quality's default multiplier (1,200/s normal, 3,000/s legendary, as the wiki lists). Since 2.0 a segment has **no flow limit inside it** (wiki, Fluid system), so the only limit per segment is its pumps; the 6,000/s limit per connection and the 320-tile spread rule are not checked. Segments are sorted largest first and start collapsed.
- **Measured:** about 7 ms on the 16,937-entity Step 7 of the rocket book.
- **Not done:** inserters picking up from belts (lane and stack effects), custom `pickup_position` / `drop_position` vectors, stack inserters stacking on belts (up to `max_belt_stack_size`), inserters dropping on the ground, loaders, splitter lane balance, which fluid a segment carries, fluid mixing, and flow rates per segment.

### 4. Power

- Total power draw (peak, plus drain) by entity type, using modules and quality.
- Generation inside the blueprint (solar, steam, nuclear, fusion), with average solar based on the planet.
- Pole coverage: entities outside any pole's supply area. Pole networks that are not connected to each other.

**Implemented in M4 plan step 2** (`src/core/analysis/power.ts`, `effects.ts`; fields in 03 § Power fields):

- **Needs game data.** Without a DB, `AnalysisResult.power` is `null` and the panel says "Requires game data".
- **Electric consumers** are entities with an `electric` energy source that do not produce or store power (solar panels, generators, accumulators, lightning attractors and energy interfaces are left out, poles too). Rows are per name and quality, sorted by peak draw. Peak = working power + drain:
  - **Drain:** the energy source's `drain`; crafting machines (assembling machines, furnaces, rocket silo) without one drain `energy_usage / 30`, so an assembling machine 3 peaks at 388 kW, as the game's tooltip shows.
  - **Default:** `energy_usage × max(0.2, 1 + consumption) × quality + activeEnergyUsage`. The quality factor is `crafting_machine_energy_usage` only for machines with `quality_affects_energy_usage`. The rocket silo's launch power and the agricultural tower's crane count in the peak.
  - **Inserters:** `(energy_per_movement × extension_speed + energy_per_rotation × rotation_speed) × 60 × inserter speed quality` (taken as energy per tile of extension and per turn; this gives 1.1's 13.2 kW for the 1.1 inserter speeds).
  - **Beacons:** `energy_usage × beacon_power_usage` quality multiplier (legendary 1/6).
  - **Roboports:** peak at the energy source's `input_flow_limit` (5 MW, recharging robots and the buffer). **Electric turrets:** only the drain; shots draw from the buffer and are not counted.
  - Lamps and combinators are counted as always on.
- **Module effects** (`effects.ts`, reused by Production): modules in the entity's module inventory (insert plan `in_inventory` id: crafting machines and the silo 4, labs 3 and beacons 1 from the corpus, mining drills 2 from `defines.inventory`). Quality scales only a module's beneficial effects (`module_<effect>` multipliers); penalties such as a speed module's consumption stay. A beacon affects receivers (crafting machines, drills, labs) whose box overlaps the beacon box grown by `supply_area_distance`. Its modules' effects are multiplied by `distribution_effectivity` + `distribution_effectivity_bonus_per_quality_level × level` and by `profile[n − 1]`, n = beacons with modules affecting the receiver (only same-named ones for `beacon_counter: same_type`). Effects are filtered by the receiver's and the beacon's `allowed_effects`. The receiver's `base_effect` is included.
- **Generation:** solar panels, generators, burner generators, fusion generators and energy interfaces, × the `default` quality multiplier (unverified in game). **Solar** peak = `production × solar-power %` of the surface; average = 70 % of that on a planet (day-night cycle), the same as peak in orbit (`solar_power_in_space`, no night). The surface is a setting: a planet, a planet's orbit, or **Auto**, which picks the orbit of Nauvis for a blueprint that looks like a space platform (platform foundation tiles, a hub, asteroid collectors or thrusters) and Nauvis otherwise.
- **Heat:** reactors output `consumption × (1 + neighbour_bonus × neighbours) × default quality`; neighbours are same-named reactors whose boxes share a whole edge (a 2 × 2 block gives 3× each). Reactors and other burner, heat or fluid powered entities are also listed as "Fuel, heat or fluid powered".
- **Accumulators:** count, storage `buffer_capacity × accumulator_capacity` quality (1 + level) and output flow limit.
- **Pole coverage:** a pole's supply area is its centre ± `supply_area_distance` (unlike beacons). An electric entity (consumers, generators and accumulators alike) is powered when its tile box overlaps a supply area by more than an edge. Unpowered entities are listed and selectable. Quality does not grow supply areas here (unverified). **Space platforms need no poles**, so the coverage check is skipped when the surface is an orbit.
- **Pole networks:** poles joined by copper wires (connector 5). A power switch's two sides (connectors 5 and 6) join their networks only when `switch_state` is true; switches controlled by a circuit condition are taken at their saved state. Each powered entity belongs to the network of the first pole that reaches it; networks show pole count, members, peak draw and generation. The list appears when there is more than one network.
- **Not done:** the power switch's circuit state, solar on other space locations, burner fuel consumption rates, lightning rods, heat pipe and heat exchanger capacity, and electric network priorities (accumulator charge and discharge).

### 5. Circuit networks

- Network graph: each connected red or green network as a list of members.
- For each combinator: its conditions in readable form ("if [iron-plate] > 1000 then output [signal-A] = 1").
- Lists of signals each network may carry (static analysis of constant combinators and readers).
- Shown as a list plus the canvas overlay. This report is static. Tick-by-tick simulation is the circuit debugger ([09](09-circuit-debugger.md)), which reuses this parser.

**Implemented in M4 plan step 6** (`src/core/analysis/circuits.ts`):

- **Report:** `AnalysisResult.circuits` is always present and needs **no game data**: prototype types come from the PrototypeDb or, without it, from the built-in size table, and the text uses rich text icons that show as name chips without game data. `circuits(layout, lookup)` returns `networks` and `entities`.
- **Networks:** `wireNetworks()` per colour (02 § Wires), so a combinator's input and output connectors (1/2 and 3/4) are separate ends and its two sides are separate networks. Copper wires and wire ends whose entity is missing are left out. Each network lists its members, its readers (combinator inputs, and entities with an active condition or a set-from-signals setting), its wire indexes, and the signals it may carry. Networks are sorted by member count (largest first) and numbered per colour ("Red 1", "Green 2"). Poles that only carry the wires are members that neither send nor read.
- **Signals carried:** what senders put on the network. Constant combinators send the filters of their active sections (`is_on` and a section's `active` default to true), and the values add up across constant combinators; once anything else sends the same signal the count is dropped. Decider outputs and else-outputs, the arithmetic output signal and the selector's `count_signal`, `quality_destination_signal` or time signals are sent on the **output** connectors only; `signal-each`, `signal-everything` and `signal-anything` as outputs, and the other selector operations, become the reading "input signals". Other entities send their readings (below) unless their `output_networks` excludes the colour; readers honour `input_networks` the same way. Normal quality and no quality are the same signal. Specific signals are listed first (by type and name), readings after.
- **Readable settings,** one rich-text line each (`[item=iron-plate] > 1000`, comparator `≥ ≤ ≠`), from each type's `<Type>BlueprintControlBehavior` in `runtime-api.json` (2.1.25) and its documented defaults:
  - Conditions (`CircuitCondition`: comparator `<` and constant 0 by default): shown when enabled by `circuit_enabled` (also the 1.1-era `circuit_enable_disable`, and `circuit_condition_enabled` on logistic containers): "enabled when …"; `connect_to_logistic_network` + `logistic_condition`: "enabled when the logistic network has …"; rail signals `circuit_close_signal` ("closes when"), gates `circuit_open_gate`, agricultural towers' harvesting and planting conditions, turrets' ignore-unlisted-targets condition. Programmable speakers always use theirs ("plays when"). Splitters show their input and output side conditions when `set_input_side` / `set_output_side` is on, display panels each message ("shows [icon] text when …").
  - Deciders: "if C1 and C2 or C3 then OUT, OUT" plus an "else …" line. `and` binds tighter than `or`; `compare_type` defaults to `or`. An output copies the input count by default ("[A] (input count)", "(input count from red)"), else outputs `constant` (default 1). A signal read from one wire colour only is marked "(red)" / "(green)" from `first_signal_networks` and the like.
  - Arithmetic: "[A] × 4 → [B]" (operation default `*`, shown as ×; `/` as ÷); constants default to 0. Selector: one line per operation (`select` by default: largest input at index 0).
  - Constant combinators: up to 12 "signal = value" pairs, "switched off", or "no signals".
  - Readings ("outputs contents", "outputs charge as [A]"): `read_contents` (on by default for containers, logistic, infinity, proxy and linked containers, cargo landing pads and platform hubs), `circuit_read_hand_contents` (inserter hand or belt contents), storage tanks' contents (`circuit_mode_of_operation` 1, the default, or 2; 0 is none **(verify)**), accumulator charge (`read_charge`, on by default), train stop readings, rail signal state, roboport robot counts and network contents, and the other `read_*` flags with their signal fields. Set-from-signals settings: recipes, requests, filters, hand size, train limit, priority, research, lamp colours.
- **Which entities are described:** every entity on a red or green wire, every combinator (wired or not), and unwired entities with a logistic condition (only that line, since the rest needs a wire). Entities with the same name and the same lines are grouped into one row with a count; combinators come first, then by name. Unknown prototypes (no type) still show their conditions.
- **Untrusted names:** a signal name or quality that is not `[A-Za-z0-9_.-]+` is written as plain text, so it cannot open or close a rich text tag. Display panel text is user text and goes through the rich text parser like labels.
- **UI:** the Circuits report is the last section of the Analysis tab (04 § Side panel), with Networks (colour dot, number, member count, the signals as icons with constant values, readings as small labels) and Settings (entity icon and name, count, the lines with icons). A network row selects its members and highlights its wires on the canvas (04 § Overlays).
- **Measured** without game data: 3.5 ms on the 3,796-entity nuclear plant, 2.8 ms on the 16,937-entity Step 7 of the rocket book.
- **Not done:** an overlay with every network's id on the canvas, lab research conditions, the meaning of each `read_*` mode beyond on/off (for example `circuit_hand_read_mode` pulse or hold, `circuit_contents_read_mode` for belts), mining drill `circuit_read_resources` defaults (only explicit values count), and signal values beyond constant combinators (no simulation).

### 6. Validation (warnings)

| Code | Condition |
| --- | --- |
| `unknown-prototype` | Entity, tile, item or recipe not in the PrototypeDb (missing mod?) |
| `overlap` | Collision boxes overlap on the same layer |
| `invalid-recipe` | Recipe not allowed in this machine (category mismatch or surface conditions) |
| `invalid-module` | Module effect not allowed by the recipe or machine |
| `unpowered` | Entity needs electricity and no pole covers it |
| `wire-out-of-reach` | Wire longer than the pole's or entity's reach |
| `underground-unpaired` / `underground-too-far` | |
| `dangling-belt` | Belt ends pointing into nothing (info level) |
| `quality-unavailable` | Quality level not unlocked by the loaded mods |

Each warning has a severity (error, warning or info), the entity ids involved and a short fix hint. The warnings list is clickable and highlights the entities on the canvas.

**Implemented in M4 plan step 4** (`src/core/analysis/validation.ts`; fields in 03 § Validation fields):

- **Report:** `AnalysisResult.validation` is always present. `validation(db, layout, { power, production })` returns `warnings` (sorted by severity, code, then name) and `counts` (occurrences per severity). Occurrences of the same problem are grouped into one row by code, prototype, related prototype, detail and limit, with a count, the largest measured `value`, and every entity involved (`indexes`). Unpowered entities and failed surface conditions are taken from the power and production reports, not computed twice. `warningText` builds the row text, `WARNING_HINTS` the hint per code.
- **Severities:** errors are things the game refuses or drops: `unknown-prototype`, `overlap`, `invalid-recipe` (category), `invalid-module`, `wire-out-of-reach`, `underground-too-far`. Warnings may be intended: `quality-unavailable`, `unpowered`, `invalid-recipe` (surface conditions, since the blueprint may be meant for another surface), unpaired underground belts. Info: unpaired pipes to ground (a pipe end at a blueprint edge is common) and `dangling-belt`.
- **Without game data** only `overlap` (from the built-in size table) and unpaired undergrounds run, as below.
- **`unknown-prototype`:** entity, recipe and insert-plan item names, tile names, and names inside settings: every object with a string `name` in `control_behavior`, `filters`, `filter` and `request_filters`, read as a signal (`type` item by default, fluid, virtual, entity or recipe; other signal types are not checked). Those are marked "(in settings)". The game drops entities that reference unknown names on import (the 1.1 outpost book's 0.14 ammo names, the rocket book's `rocket-control-unit`).
- **`quality-unavailable`:** an entity's `quality` or `recipe_quality`, an insert plan's `id.quality` or a signal's `quality` that the DB does not have.
- **`overlap`:** two entities collide when their collision layer sets intersect (03 § Validation fields), except two of the same prototype with `not_colliding_with_itself`, and their collision boxes, placed at the position and rotated to the (cardinal) direction, overlap by more than 10⁻⁴ tiles. Without game data the footprints shrunk by 0.1 tiles are used and everything collides. Left out: rails, rail ramps, supports and signals (rails overlap each other by design, and curved and diagonal rails do not collide as boxes), rolling stock, entities facing a diagonal, and unknown entities. Run on 4-tile spatial index cells (the 32-tile cells used for hit testing hold about 1,000 entities in a dense base, which made the pass 160 ms on Step 7). The collision rules live in `analysis/collision.ts`, which the place tool also uses (05 § Place).
- **`invalid-recipe`:** a crafting machine (assembling machine, furnace, rocket silo) whose recipe (its `fixed_recipe`, else the blueprint's) shares no category with the machine's `crafting_categories`; `parameter-N` recipes are skipped. Surface conditions: see § 2.
- **`invalid-module`:** more modules than `module_slots`; a module whose category the machine's or the recipe's `allowed_module_categories` leaves out; a module with a beneficial effect (§ 4) that the machine's `allowed_effects` or the recipe forbids (productivity without `allow_productivity`, the other effects through `disallowedEffects`). Penalties never block a module: speed modules carry a quality penalty and still go into beacons and into casting recipes.
- **`wire-out-of-reach`:** reach is the smaller of the two ends' reaches: a pole's `maximum_wire_distance` + its quality's wire reach bonus, else `circuit_wire_max_distance`. Between two poles the length is the distance between their centres; otherwise it is the gap between the two selection boxes. **Fitted to the corpus, not confirmed in game:** centre distance flags wires the game itself exported (a combinator 11.0 tiles from a substation, reach 9; up to 1.22 × reach in the nuclear plant), the selection-box gap stays at or below 0.96 × reach for every wire in every 2.x and game-upgraded string, and the game's upgrade of the 1.1 outpost book dropped exactly the pole-to-pole wires longer than the centre reach while keeping longer pole-to-train-stop and pole-to-combinator ones.
- **Undergrounds:** underground belts and pipes to ground are grouped into lines (same name, axis and row). An underground belt's `direction` is its flow for both ends (`type` input or output); a pipe to ground's `direction` is its above-ground side, so a pair faces away from each other. Along the line, ends pair like brackets: an output (or closing pipe) takes the nearest open input behind it, so an end placed inside a pair takes the connection, as same-tier undergrounds do in game. A pair farther apart than the prototype's `max_distance` (pipes: the underground connection's `max_underground_distance`) is `underground-too-far` when another prototype of the same type reaches that far (the balancer book's "blue" designs with fast undergrounds 9 apart), else both ends count as unpaired (a pipe to ground 16 tiles from the next one is two separate pipe ends). Without game data there is no distance limit.
- **`dangling-belt`:** a transport belt or underground belt output whose front tile holds nothing that takes its items (a belt not facing it, an underground or linked belt, a splitter, an input loader). The neighbour rules are the belt sprite rules (`feedsForward` in `src/core/sprites/shapes.ts`). Every balancer's outputs show up here, which is why it is only info.
- **UI:** the Validation report is the first section of the Analysis tab (04 § Side panel), with Errors, Warnings and Notes lists; rows wrap, show the measured value against its limit (`9.6 / 9`) and select their entities. The header names errors and warnings ("11 errors · 3 warnings"), else the notes, else "no problems".
- **Measured:** about 17 ms on the 16,937-entity Step 7 of the rocket book (10 ms without game data). Every game-exported 2.x string in the corpus has no errors.
- **Not done:** entity `surface_conditions` (not in the DB), tiles under entities (`water_tile` and similar layers), `quality-unavailable` for quality levels that exist but are not unlocked by research, the pole wire bonus for circuit wires to non-poles, belt reader and splitter filter checks, fluid mixing.

### 7. Diff

Compare two blueprints (two documents, or the current state against the imported original):

- Entities added, removed and changed (matched by position, then by name).
- Production and power deltas.
- Visual diff overlay: green added, red removed, yellow changed.

The agent uses the diff to present proposed changes (see [07](07-agent-acp.md)).

**Implemented in M4 PR 7** (`src/core/analysis/diff.ts`; `compare()` in `analysis/index.ts` runs in the analysis worker). The alignment and the matching passes live in `src/core/analysis/match.ts` (`alignmentOffset`, `matchEntities`), shared with the sub-blueprint update ([11 § Updating an instance](11-sub-blueprints.md#updating-an-instance)):

- **Direction:** `before` is the blueprint picked in the Compare section, `after` the one on the canvas, so "added" means present on the canvas and not in the other one.
- **Alignment:** blueprint positions are relative to the blueprint's centre (unless it uses absolute snapping), so one added entity at an edge shifts every other position, and a blueprint with absolute snapping has unrelated coordinates altogether (the corpus pair is 70 tiles east and 450 north apart). The diff first finds the offset that lines up the most entities by name and position: candidates are the most frequent shifts between same-name entities (rarest names first, at most 20,000 pairs, the 8 most frequent shifts; a group too big for what is left of the budget, such as a row of 150 belts, is sampled evenly rather than skipped), plus no shift; ties keep the smaller shift. The UI shows a non-zero offset as "Aligned by".
- **Matching** at each (shifted) position, in three passes: identical entities, then the same name, then the same prototype type (an upgrade, such as stack inserter → bulk inserter, or assembling machine 2 → 3). Unmatched entities are added or removed. Different types at one position are a removal plus an addition. Without game data the type comes from the built-in size table.
- **Changed** lists the top-level entity keys that differ (`entity_number` and `position` excluded; values compared as JSON, ignoring key order; a default the game writes out on export equals leaving it out, see **Game defaults**), plus `wires` when a wire to the entity was added or removed. Wires are compared through the matched entities, so renumbering is not a change; a wire to a removed entity counts as removed.
- **Game defaults** (`withGameDefaults` in `src/core/analysis/game-defaults.ts`): an entity placed or wired in the editor may leave out settings that the game writes out when the blueprint goes through it. They are filled in on both sides for the comparison only (never in the blueprint, 02 § Round-trip guarantee): `type: "input"` on underground belts, `recipe_quality: "normal"` with a recipe, and on rail and chain signals the `control_behavior` the game writes once they are wired (read the signal, do not close it, `signal-red`, `signal-yellow` and `signal-green`, and `signal-blue` on chain signals). The blue signal is not verified against the game. A `null` signal ("none") is not the default. The other defaults listed in 02 § Version handling are still reported as changes.
- **Tiles** are compared by shifted position (added, removed, changed name). **Blueprint keys** that differ are listed too, except `item`, `version` (changes with every game update), `entities`, `tiles` and `wires`.
- **Deltas** come from analysing both blueprints with the same settings: the bill of materials per item (works without game data), electric peak, drain and generation, and the net rate of every flow (with game data). Values within 10⁻⁶ relative count as equal.
- **UI:** the Compare report is the last section of the Analysis tab (04 § Side panel). Its picker lists every other open document that is a blueprint, by its tab title (a document is one blueprint or planner, 05 § Document model). The choice stays while the user switches tabs, so each document can be compared with the same blueprint. Added and changed rows select their entities; removed rows have nothing to select. The canvas overlay (04 § Overlays) has its own checkbox.
- **Measured:** about 70 ms for the diff of the 16,937-entity Step 7 with a shifted copy, 110–140 ms with both analyses (no game data).
- **Not done:** comparing with the imported original (needs M5 editing; `source.originalString` is kept for it), rows for removed entities on the canvas (hover or select), diffs of `schedules` and `stock_connections` beyond the blueprint-key list, and a side-by-side view.

## Data used

Everything comes from the PrototypeDb (03). If no DB is loaded, only Inventory and the structural checks (overlap via the built-in size table, unpaired undergrounds) run. Rate-based reports show "requires game data".
