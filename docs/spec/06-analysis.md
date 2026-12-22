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
- **Copy** writes `count × display name (quality)` lines. The constant combinator "request" blueprint and the raw-resource expansion are not built yet. Tracked in #185.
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
- **Not done:** labs and research, boilers, offshore pumps and other fluid producers outside recipes, agricultural towers, asteroid collectors, quality output distributions, research productivity bonuses, burner fuel consumption, and spoilage beyond the marker. Tracked in #179, #180.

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
- **Not done:** inserters picking up from belts (lane and stack effects), custom `pickup_position` / `drop_position` vectors, stack inserters stacking on belts (up to `max_belt_stack_size`), inserters dropping on the ground, loaders, splitter lane balance, which fluid a segment carries, fluid mixing, and flow rates per segment. Inserters, belts and loaders: #183.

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
- **Not done:** the power switch's circuit state, solar on other space locations, burner fuel consumption rates, lightning rods, heat pipe and heat exchanger capacity, and electric network priorities (accumulator charge and discharge). Tracked in #181.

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
- **Not done:** an overlay with every network's id on the canvas, lab research conditions, the meaning of each `read_*` mode beyond on/off (for example `circuit_hand_read_mode` pulse or hold, `circuit_contents_read_mode` for belts), mining drill `circuit_read_resources` defaults (only explicit values count), and signal values beyond constant combinators (no simulation). Overlay and read modes: #184.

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
- **Not done:** entity `surface_conditions` (not in the DB), tiles under entities (`water_tile` and similar layers), `quality-unavailable` for quality levels that exist but are not unlocked by research, the pole wire bonus for circuit wires to non-poles, belt reader and splitter filter checks, fluid mixing. Surface conditions, tiles, qualities and fluid mixing: #182.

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
- **Not done:** comparing with the imported original (needs M5 editing; `source.originalString` is kept for it), rows for removed entities on the canvas (hover or select), diffs of `schedules` and `stock_connections` beyond the blueprint-key list, and a side-by-side view. Tracked in #186.

### 8. Belt checks

On demand, not part of the report: the agent's `trace_belt` and `check_balancer` (07 § Read tools). Pure core, fast enough to run in the tool host. `src/core/analysis/belt-graph.ts`, `belt-trace.ts`, `balancer.ts`.

- **Belt graph** (`beltGraph(layout, typeOf, include?)`): transport belts, underground belts and splitters facing a cardinal direction (types from the prototypes, else the size table). An entity feeds the belt entity on the tile in front when that one takes items from that side: a belt unless it faces back, an underground entrance from behind or a side, an underground exit from a side, a splitter from behind. An underground entrance feeds its paired exit (06 § 6 pairing, distance not checked: validation reports it). A splitter records each half (left, right seen facing the flow) with the node it feeds. A front tile holding a belt entity that does not take the items is **blocked**. A belt fed from a side side-loads (records the side and the near lane) when it is also fed from behind or from the other side; fed from one side only, it is a corner. Underground entrances and exits never turn, so a feed into their side always side-loads. Lanes are recorded but not modelled further.
- **Trace** (`traceBelt(graph, start, upstream?)`): downstream it follows the single next entity until a splitter (the trace ends there with both halves' targets), an end (open or blocked), a loop, or 1,000 steps; each step lists side-loads and other belts that join. Upstream it follows the single feeder until nothing feeds it (`start`) or several do (`merge`).
- **Balancer** (`checkBalancer(graph, { budgetMs })`):
  - **Boundary:** with an `include` filter (the tool's area or entity_numbers) the graph holds only the selected entities, so the selection is the balancer's boundary: a selected belt fed from outside it is an input, and a belt or splitter half that feeds a belt outside it is an output. That is the point of selecting: the balancer is checked on its own, not with the factory around it.
  - **Inputs:** nodes nothing feeds that have a free tile behind them (an unfed belt behind which another belt entity stands carries nothing). **Outputs:** belts and underground exits with a free tile in front, and both halves of a last splitter whose two halves lead nowhere. A splitter half with nothing in front next to a half that goes on fills up and blocks in game, so it is not an output; neither is an unpaired underground entrance. Nodes that reach no output are dead ends, and a splitter treats a half that leads only to them as blocked.
  - **Shares:** in a network without loops, one pass in topological order carries every input's amount at once; with a loop, one unit is pushed from each input through the graph, a splitter splitting it evenly over its open halves (an output priority sends it all to that half when open; filters and input priorities are ignored, with a note), until it has reached outputs; loops converge. `shares[i][o]` is rounded to 4 places; `lost` is what never arrives. `all_reach_all`: every share is above zero. `balanced`: every share is 1 / outputs within 10⁻³. Both are judged on the unrounded shares (a share after 15 halvings rounds to 0 but still arrives). With a loop, propagation runs for the node count plus 100,000 rounds; flow still moving after that is not counted as lost, and a note says the shares did not settle. These are free-flow shares: designs that only balance when outputs back up read uneven (4_3, 6_3, 8_3 and 8_6 in the corpus book).
  - **Throughput-unlimited:** max flow (unit capacity per belt, two per splitter) from every set of k inputs to every set of k outputs must be k. All sets when there are at most 20,000 pairs, else each single pair and all inputs to all outputs (`checked: 'partial'`). The check stops at the time budget (2 s by default, counted from the start of this check, after the shares; `stopped`), since the tool host runs on the renderer thread.
  - **Corpus:** every labelled design of `balancer_book.txt` gets its input and output counts; every "tu" design reads balanced and TU, and the plain ones mostly fail TU as they should (`tests/unit/balancer-corpus.test.ts`). Known gap: 16_16 Ytterby and the 128 × 128 read as not every input reaching every output (deeply woven undergrounds or lane tricks; not yet explained, #138). Measured: the 128 × 128's shares take about 40 ms (3.4 s before the one-pass order); its throughput check runs to the 2 s budget and stops (`stopped`). The 16 × 16 takes about 5 ms in all.

### 9. Balancer generation

User decision, 2026-12-20. The agent checks balancers with `check_balancer` (§ 8), but laying out splitters and undergrounds on a grid is the part a language model does badly. These tools give it a verified layout to place instead. They are agent read tools (07 § Read tools): they return `place` ops for `propose_edits` and never change the document. Every layout they return passes `check_balancer` first. Templates are generated offline by the SAT encoder (#203). The SAT layout encoding is built and measured (spike #199, faster 8 → 8 #210); the `generate_balancer` tool on it is **not yet** (#200).

- **Templates** (`find_balancer`; `src/core/balancers`): text grids laid out by the SAT encoder below, not drawn by hand and not copied from community books, so they fall under the app's own licence. `tests/corpus/balancer_book.txt` is only test data and a benchmark. `pnpm gen:balancers` (`scripts/gen-balancers.mts`, run by Node with a resolve hook, `scripts/ts-resolve.mts`, so it imports core directly) writes them to `src/core/generated/balancer-templates.ts`, which `templates.ts` exports with the `BalancerTemplate` type; the solver (`cadical-wasm`, a dev dependency) stays out of the app. Grid format (`grid.ts`): rows of two-character cells, top row first, items flowing north with inputs at the bottom: `..` empty, `b` belt, `i` underground entrance, `o` underground exit, `s` splitter (two cells across the flow), each followed by `^ > v <`. The parser pairs each entrance with the nearest exit ahead of it and records the longest pair.
  - **Sizes:** every n → m with 1 ≤ n, m ≤ 8 except 1 → 1. Each size has the small network's layout, id `n-m`; when check_balancer reads it as TU (always for 1 → m and n → 1), that is the size's only template, otherwise the TU network's layout is a second one, `n-m-tu`. `tu` is check_balancer's verdict on the grid, with every combination checked, which `templates.test.ts` confirms in all four directions together with the inputs, outputs, no loss and balance. Not laid out by the generator (#220): no plain template for any n → 5 or n → 6 with n ≥ 2 but 2 → 6 (2–8 → 5, 3–8 → 6), and no TU template for those, for 2 → 6, for n → 7 with n ≥ 2, for 3 → 8 and 5–8 → 8, and for n → 3 and n → 4 with n ≥ 4 but 4 → 4. So 6 → 6 and 8 → 8 TU have no template yet; `find_balancer` answers `found: false` for them. Checked in game: not yet (#204).
  - **Generation** (`pnpm gen:balancers [--only 8-8,6-6] [--budget <s>] [--give-up <n>] [--jobs <n>]`): for each size and kind, the network family below is laid out at the smallest area found (`smallestLayout`, `sat/search.ts`): grid sizes from the widest side to 2 tiles wider, lengths 1 to 30, tried in order of area, then width, so the first that solves is the smallest. Each size is tried with edge splitters first and, when they prove it too small, without them: edge splitters do miss layouts (the 4 → 4 butterfly solves at 4 × 7 only without them). A solve that runs out of its budget (120 s by default) does not count, and the search goes on with the next size, until 15 solves in a row have run out of budget (`--give-up`): then the size is reported as not laid out. In the first full run, every layout found came within 9 timeouts in a row, while the searches that went on reached 30 without one, at 2 minutes each. A size within one proven too small (no wider and no longer) is skipped. Underground reach 5 (the base underground belt), so every template fits every tier. A layout that fails check_balancer (inputs, outputs, loss, balance) stops the script: the encoding would be wrong. Sizes run in parallel child processes (`--jobs`, default half the cores, at most 16), so solve times vary with the load. `--only` regenerates some sizes and keeps the others. The script prints, per template, its size, the time of the solve that found it and of the whole search, and the book's smallest design of that n → m, and lists the sizes it could not lay out.
  - **Generated set** (2026-12-22: `pnpm gen:balancers`, default settings, 16 jobs on 32 threads, 2 h 37 min). Size is width × length in tiles. Times are the solve that found the layout and the whole search, measured with the other jobs running; * marks a search in which a solve ran out of budget, so a smaller layout may exist. The book columns are the smallest design of that n → m in raynquist/balancer (`tests/corpus/balancer_book.txt`), any and TU, as a benchmark only; – means the book has none.

    | n → m | template | size | found in s | search s | book (smallest) | book TU |
    | --- | --- | --- | --- | --- | --- | --- |
    | 1 → 2 | 1-2 (TU) | 2 × 2 | 0.0 | 0.0 | – | – |
    | 1 → 3 | 1-3 (TU) | 4 × 5 | 0.0 | 0.1 | 4 × 5 | 4 × 5 |
    | 1 → 4 | 1-4 (TU) | 4 × 3 | 0.0 | 0.0 | 4 × 4 | 4 × 4 |
    | 1 → 5 | 1-5 (TU) | 6 × 10 | 11.5 | 86.8 | 5 × 7 | 5 × 7 |
    | 1 → 6 | 1-6 (TU) | 7 × 8 | 3.3 | 34.0 | 6 × 5 | 6 × 5 |
    | 1 → 7 | 1-7 (TU) | 8 × 5 | 0.1 | 0.8 | 7 × 6 | 7 × 6 |
    | 1 → 8 | 1-8 (TU) | 8 × 4 | 0.0 | 0.3 | 8 × 5 | 8 × 5 |
    | 2 → 1 | 2-1 (TU) | 2 × 3 | 0.0 | 0.0 | – | – |
    | 2 → 2 | 2-2 (TU) | 2 × 2 | 0.0 | 0.0 | – | – |
    | 2 → 3 | 2-3 (TU) | 4 × 7 | 0.0 | 0.2 | 4 × 8 | – |
    | 2 → 4 | 2-4 | 4 × 3 | 0.0 | 0.0 | 4 × 4 | 4 × 7 |
    | 2 → 4 | 2-4-tu (TU) | 6 × 4 | 0.0 | 0.1 | 4 × 4 | 4 × 7 |
    | 2 → 6 | 2-6 | 7 × 8 | 2.4 | 19.0 | 8 × 6 | – |
    | 2 → 7 | 2-7 | 8 × 6 | 0.4 | 2.8 | 8 × 6 | – |
    | 2 → 8 | 2-8 | 8 × 4 | 0.0 | 0.2 | 8 × 5 | 8 × 7 |
    | 2 → 8 | 2-8-tu (TU) | 8 × 13 | 62.0 | 1381.9* | 8 × 5 | 8 × 7 |
    | 3 → 1 | 3-1 (TU) | 3 × 4 | 0.0 | 0.0 | 4 × 6 | 4 × 6 |
    | 3 → 2 | 3-2 | 3 × 3 | 0.0 | 0.0 | 5 × 7 | – |
    | 3 → 2 | 3-2-tu (TU) | 3 × 9 | 0.0 | 0.1 | 5 × 7 | – |
    | 3 → 3 | 3-3 (TU) | 5 × 6 | 0.0 | 0.3 | 5 × 9 | 5 × 9 |
    | 3 → 4 | 3-4 | 4 × 6 | 0.0 | 0.1 | 7 × 7 | – |
    | 3 → 4 | 3-4-tu (TU) | 5 × 7 | 0.0 | 0.2 | 7 × 7 | – |
    | 3 → 7 | 3-7 | 7 × 7 | 0.7 | 4.1 | 8 × 10 | – |
    | 3 → 8 | 3-8 | 9 × 4 | 0.0 | 0.3 | 8 × 8 | – |
    | 4 → 1 | 4-1 (TU) | 4 × 4 | 0.0 | 0.0 | 4 × 4 | 4 × 4 |
    | 4 → 2 | 4-2 | 4 × 3 | 0.0 | 0.0 | 4 × 4 | 4 × 7 |
    | 4 → 2 | 4-2-tu (TU) | 4 × 7 | 0.0 | 0.1 | 4 × 4 | 4 × 7 |
    | 4 → 3 | 4-3 | 4 × 9 | 0.0 | 0.5 | 7 × 7 | – |
    | 4 → 4 | 4-4 | 4 × 7 | 0.0 | 0.1 | 4 × 10 | 4 × 10 |
    | 4 → 4 | 4-4-tu (TU) | 5 × 7 | 0.0 | 0.2 | 4 × 10 | 4 × 10 |
    | 4 → 7 | 4-7 | 8 × 9 | 111.8 | 274.3 | 9 × 9 | – |
    | 4 → 8 | 4-8 | 10 × 4 | 0.0 | 0.8 | 8 × 6 | 8 × 12 |
    | 4 → 8 | 4-8-tu (TU) | 8 × 13 | 61.4 | 1150.9* | 8 × 6 | 8 × 12 |
    | 5 → 1 | 5-1 (TU) | 5 × 5 | 0.0 | 0.1 | 6 × 7 | 6 × 7 |
    | 5 → 2 | 5-2 | 5 × 4 | 0.0 | 0.1 | 6 × 9 | – |
    | 5 → 2 | 5-2-tu (TU) | 5 × 10 | 0.7 | 4.1 | 6 × 9 | – |
    | 5 → 3 | 5-3 | 5 × 8 | 0.1 | 0.5 | 7 × 11 | – |
    | 5 → 4 | 5-4 | 5 × 7 | 0.0 | 0.3 | 8 × 10 | – |
    | 5 → 7 | 5-7 | 8 × 10 | 62.4 | 483.4* | 9 × 15 | – |
    | 5 → 8 | 5-8 | 8 × 9 | 7.3 | 102.5 | 8 × 14 | – |
    | 6 → 1 | 6-1 (TU) | 6 × 6 | 0.0 | 0.2 | 6 × 6 | 6 × 6 |
    | 6 → 2 | 6-2 | 6 × 5 | 0.0 | 0.1 | 7 × 6 | – |
    | 6 → 2 | 6-2-tu (TU) | 6 × 9 | 0.0 | 2.7 | 7 × 6 | – |
    | 6 → 3 | 6-3 | 6 × 8 | 0.1 | 0.8 | 7 × 6 | 10 × 12 |
    | 6 → 4 | 6-4 | 8 × 5 | 0.0 | 0.4 | 6 × 11 | – |
    | 6 → 7 | 6-7 | 9 × 10 | 52.1 | 564.3* | 9 × 14 | – |
    | 6 → 8 | 6-8 | 8 × 9 | 2.4 | 30.0 | 8 × 13 | – |
    | 7 → 1 | 7-1 (TU) | 7 × 6 | 0.0 | 0.2 | 7 × 6 | 7 × 6 |
    | 7 → 2 | 7-2 | 7 × 5 | 0.0 | 0.1 | 8 × 6 | – |
    | 7 → 2 | 7-2-tu (TU) | 7 × 10 | 8.9 | 27.0 | 8 × 6 | – |
    | 7 → 3 | 7-3 | 7 × 8 | 0.3 | 2.8 | 9 × 8 | – |
    | 7 → 4 | 7-4 | 9 × 5 | 0.0 | 0.6 | 9 × 9 | – |
    | 7 → 7 | 7-7 | 9 × 10 | 65.2 | 467.6* | 7 × 14 | – |
    | 7 → 8 | 7-8 | 8 × 10 | 37.3 | 64.3 | 9 × 15 | – |
    | 8 → 1 | 8-1 (TU) | 8 × 6 | 0.0 | 0.3 | 8 × 6 | 8 × 6 |
    | 8 → 2 | 8-2 | 8 × 5 | 0.0 | 0.2 | 8 × 6 | 8 × 8 |
    | 8 → 2 | 8-2-tu (TU) | 8 × 9 | 0.7 | 23.5 | 8 × 6 | 8 × 8 |
    | 8 → 3 | 8-3 | 8 × 8 | 0.2 | 8.1 | 8 × 9 | – |
    | 8 → 4 | 8-4 | 10 × 5 | 0.0 | 0.8 | 8 × 7 | 8 × 13 |
    | 8 → 7 | 8-7 | 9 × 12 | 10.9 | 988.0* | 9 × 15 | – |
    | 8 → 8 | 8-8 | 8 × 11 | 12.3 | 108.6 | 8 × 12 | 8 × 18 |

    Against the book, by area: smaller or the same for every size the book has, except 1 → 5, 1 → 6, 2 → 6 and 6 → 3, and the TU 2 → 8, 4 → 8 and 8 → 2, where the book's designs are smaller (the TU family, Beneš blocks with merges, is larger than the book's TU designs).
  - **Picking:** templates with the requested inputs and outputs, TU when asked, within `max_width` (across the flow) and `max_length` (along it), and whose longest underground pair is within the tier's `max_distance`. The smallest area wins, then a TU one.
  - **Tier:** `belt` names a transport belt (default `transport-belt`). With game data the underground belt and splitter are the ones with the same `speed`, preferring the same name prefix (`fast-`), and the underground's `max_distance` limits the templates. Without game data the names follow the prefix (`fast-underground-belt`, `fast-splitter`), any other name is refused, and reach is not checked.
  - **Placing:** turned clockwise in quarter turns to the flow `direction` (0, 4, 8 or 12), with the top-left corner of its bounding box on the tile `origin`. The tool runs check_balancer's core on the placed layout and returns its result with the ops. No template fits: `found: false` with a message (an underground reach too short for the tier says so) and every template's size.
- **SAT layout** (`src/core/balancers/sat`; spike #199, #210, tool `generate_balancer` #200): a splitter network is laid out on a W × L grid by a SAT solver, and the result goes through check_balancer's core.
  - **Network** (`network.ts`): inputs, outputs, splitters and the edges between them; a splitter has one or two edges in and out, and either half may carry either edge. Built from a grid (`networkOfGrid` follows each belt path from an input or splitter half to the splitter or output it ends at; a side-load throws) or a family (below). An optional colour per edge (`colours`) says which edges are interchangeable: a layout may connect any edge of a colour where the network has one. Without it each edge has its own colour. The butterfly is coloured as a recursive balancer, as Factorio-SAT's network files are: a layer of splitters sends one output of each into one half-size balancer and the other into a second, so all inputs share one colour, all outputs share one, and an edge out of layer j < k − 1 at belt p has the colour (j, p mod 2^(j+1)). Any layout that keeps those colours is balanced, and 2^k colours replace one per edge (8 against 32 at 8 → 8). `validateNetwork` refuses an edge that does not start at a declared input or splitter or end at a declared splitter or output, then checks the edge counts, and a `colours` that is not one integer per edge.
  - **Network families** (`families.ts`; #203). Each is coloured so that any layout keeping its colours has its properties, and `families.test.ts` checks every n → m up to 8 for balance by free-flow shares and the TU ones for TU by max flow.
    - **Stages** on 2^k slots: the butterfly (`butterflyNetwork(2^k)`: k layers, layer j pairing the slots that differ in bit j; balanced; TU only at 2 → 2) and the Beneš network (`benesNetwork(2^k)`: a layer whose splitters each send one belt into an upper and one into a lower half-size Beneš, then a layer taking one belt from each; 2k − 1 layers, 6 splitters at 4, 20 at 8; balanced and rearrangeable, so TU). The Beneš is coloured per sub-network: one colour for each half's inputs, one for each sub-network's outputs, so a layout keeping them has the same recursive shape. A slot holds a belt, a loop or nothing: a splitter with nothing in drops out, and so do the splitters only it fed.
    - **Small n → m** (`balancerNetwork`): with more inputs than outputs, the inputs are first merged down to m belts (one-output splitters, first two first; a merge's colour depends only on its inputs' colours). The belts then go into a butterfly of 2^k ≥ m slots whose 2^k − m spare outputs loop back into free slots; the other free slots stay empty. Each output of a balancer gets the same share of every slot, whatever it carries, and the loops send the rest round again, so the m outputs share every input evenly. Loops have their own colour. n → 1 is a tree of merges.
    - **TU n → m** (`tuBalancerNetwork`): n → 1 is the tree of merges (TU, one belt out). Otherwise the inputs go in blocks of at most m, each into a Beneš of 2^k ≥ m slots with its spare outputs looped back (a TU b → m), and output g merges output g of every block. Any k ≤ m inputs can reach k different positions on separate belts, since each block can send its inputs to any of its positions, so the whole is TU; every position gets the same share of each block's inputs, so it is balanced. With n ≤ m it is one block.
  - **Encoding** (`encode.ts`, `cnf.ts`), written from the rules of § 8, not ported; colour classes, edge splitters and the two pruning rules below are ideas from Factorio-SAT (see Licence). Items flow north. Each tile has one role: empty, a belt, an underground entrance or exit (each in four directions), or a splitter half; splitters face north only. A flow between neighbouring tiles carries one colour, that of the network edge it belongs to. A belt sends ahead and takes exactly one flow, from behind or one side (a turn): no side-loads. A splitter half sends north whenever the tile ahead is not empty, and every flow sent must be taken. An underground channel runs from an entrance to the first exit ahead facing the same way, at most `max_distance` tiles (centre to centre, as in `find_balancer`), and no other underground on that axis may sit over it, so the game cannot pair them differently. Splitters with the same colours in and out are one type, placed exactly as often as the network has them (a sequential counter, `CnfBuilder.exactly`); a splitter takes its type's colours in and sends its type's colours out, on either half. Inputs enter the bottom row from below into a belt or entrance facing north (check_balancer reads a splitter fed from outside as one input, #209), outputs leave the top row (a splitter half there is always an output); each is a run of adjacent columns carrying each colour as often as the network's inputs or outputs have it, in any order. Layouts with a simpler twin are left out, so no shortest layout is lost: an underground over empty tiles only (straight belts would do), and a splitter fed by two straight belts that sends on both halves (it could sit one row back; not in the row behind the input belts). With `edgeSplitters` (Factorio-SAT's `--edge-splitters`), a splitter type fed only by inputs sits in the row behind the input belts and one feeding only outputs on both halves in the top row; a type that is both stays free, and so does one with a single output (the top row's halves are all outputs, so such a splitter, the last of a 4 → 1, sits lower). It prunes the search hard and can miss a shorter layout: the 4 → 4 butterfly solves at 4 × 7 only without it (#203), so the template generator also tries without it. The solver is asked to try empty tiles and plain belts first (decision phases), which avoids stray undergrounds.
  - **Solver:** a port (`SatSolver` in `layout.ts`), so core stays pure TS. The build used is `cadical-wasm` (CaDiCaL, MIT; 943 KB WASM, 329 KB gzipped, plus 14 KB glue), picked because it has an incremental API and a terminate callback for the time budget; npm has no kissat or minisat WASM package, and `logic-solver` (MiniSat) is an older asm.js build. For now it is a dev dependency used by the tests, `pnpm bench` and `pnpm gen:balancers`; the Web Worker adapter with cancellation comes with #200. Not yet: fixed tiles and pinned ports for repairs in place (#200).
  - **Measured** (`tests/bench/sat-balancer.bench.test.ts`, Node 24, one thread, CaDiCaL 3.0.1 in `cadical-wasm`, transport belt reach 5, budget 120 s, 2026-12-21). Every layout found passed check_balancer with the right inputs and outputs.

    | Network | Too short (proven) | Smallest found | Next size |
    | --- | --- | --- | --- |
    | 2 → 2 | 2 × 1: 13 ms | 2 × 2: 7 ms | 2 × 3: 6 ms |
    | 4 → 4 butterfly | 4 × 6: 23 ms | 4 × 7: 14 ms | 4 × 8: 24 ms |
    | 4 → 4 TU (the first hand template's network, a Beneš without colours) | 4 × 8: 170 ms | 4 × 9: 161 ms | 4 × 10: 333 ms |
    | 8 → 8 butterfly | 8 × 10: 19 s | 8 × 11: 60 s | 8 × 12: over 120 s |
    | 8 → 8 butterfly, edge splitters | 8 × 10: 1.1 s | 8 × 11: 7.8 s | 8 × 12: 22 s |

    The whole bench takes about 4 minutes. Heap: 16 MB, 33 MB for 8 → 8 without edge splitters. Up to 4 belts the layouts were shorter than the first, hand-drawn templates for the same networks (4 × 7 and 4 × 9 against 4 × 9 and 4 × 10), which is why the templates are now generated (#203).

    - **What made 8 → 8 work (#210).** Before, with a colour per edge, nothing was found at 8 × 10 to 8 × 16 in 300 s but 8 × 13 (272 s), and 8 × 9 took 38 s to prove too short. Colour classes alone: 8 × 9 too short in 5 s, 8 × 11 found. Edge splitters on top made it steady: over three seeds, 8 × 11 in 9–15 s and 8 × 10 refused in about 3.5 s, with 20 solves sharing the machine. Without edge splitters the time depends on luck: 8 × 11 takes 12–190 s and 8 × 12 from 10 s to over 300 s, by seed and load. The two pruning rules speed up the proofs (8 × 10 refused in 24 s against 34 s and 62 s with either left out) and do not change the search for a layout beyond that noise.
    - **Tried without effect:** forcing a fed splitter into a higher row than its feeder (8 × 9 unsat in 38 s, before colour classes); CaDiCaL local search (`localsearch` 1) and `stabilizeonly`, both within the spread of seeds.
    - **Python (asked in #210).** Factorio-SAT `belt_balancer --fast` with python-sat's native CaDiCaL 1.9.5 on `networks/8x8` (its width counts the input and output belt columns, so its 12 is our 11): width 11 refused in 1.3 s, width 12 found in 2.9 s; without `--fast`, width 12 takes 236 s. Our own CNF on the same native solver: 8 × 10 refused in 1.0 s and 8 × 11 found in 1.9 s with edge splitters. So the encoding is as fast as Factorio-SAT's, and native code saves about 4× over the WASM build: not worth making users install Python and native solvers (see Licence).
    - **16 → 16** (butterfly, edge splitters): nothing found at lengths 14 to 24 in 10 minutes each (#216).
  - **Decision** (user, 2026-12-21; limit changed the same day in #210): `generate_balancer` runs in the app, in a Web Worker, with a time budget (#200). It has no belt limit: up to 8 belts per side it is the normal case (edge splitters make 8 → 8 take seconds), and above 8 it still runs but the request is flagged as slow and may not finish in its budget (#216). Templates remain the fast path for known sizes; the encoder produces them offline with long budgets (#203).
  - **Checked in game:** not yet; SAT layouts follow the same rules as the templates (#204).
- **Licence:** Factorio-SAT (R-O-C-K-E-T/Factorio-SAT), which made this approach known, is GPL-3.0. Porting its code or encoding makes the app a derived work. The app is GPL-3.0-or-later (user decision, 2026-12-20, #202; see 01 § Packaging and updates), so porting is allowed. Ported code keeps Factorio-SAT's copyright notice and says where it came from. Spawning Factorio-SAT (Python) from the app is out: users would need Python and native solvers.
- **Order:** templates first. The spike decides whether `generate_balancer` runs in the app, or whether SAT is used only offline to produce templates.

## Data used

Everything comes from the PrototypeDb (03). If no DB is loaded, only Inventory and the structural checks (overlap via the built-in size table, unpaired undergrounds) run. Rate-based reports show "requires game data".
