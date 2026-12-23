/**
 * Topic guides the agent reads on demand with `get_guide` (07 § Guides): the
 * system prompt lists only their summaries, so a session pays for a guide's
 * text only when it works on that topic. No game numbers (03): a guide says
 * where a fact comes from (`lookup_prototype`, an analysis report).
 */

export interface Guide {
  title: string
  /** One line for the index in the system prompt. */
  summary: string
  /** Markdown. */
  body: string
}

const BELTS = `# Belts

Belt speeds, underground max_distance and every other number come from lookup_prototype; get_analysis logistics gives the throughput of each belt in the blueprint. Never assume them.

## Direction and lanes
- A belt, underground belt or splitter faces the way items flow: 0 north, 4 east, 8 south, 12 west.
- A belt has two lanes, left and right as seen facing the flow. An inserter puts items on the far lane of a belt.

## Corners and side-loading
- A belt that ends against the side of another belt side-loads onto that belt's near lane, but only while the receiving belt stays straight: when it is also fed from behind, or from both sides.
- A belt fed only from one side turns into a corner instead, and items keep their lanes.
- Two belts side-loading a straight belt from opposite sides fill one lane each.

## Underground belts
- They come in pairs of the same prototype in one row or column, both facing the flow. The entrance has "type": "input", the exit "type": "output".
- An exit pairs with the nearest entrance of the same prototype behind it, at most max_distance tiles away. Two pairs of one prototype in the same line must not overlap or nest: weave them with another tier, or move one pair to the next line.
- Other belts and entities may stand above the gap.
- Place both ends in one propose_edits call with place and properties: { "type": "input" } or { "type": "output" }.

## Laying belts
- place_line lays a straight run in one op, facing the way it runs from from to to (give direction to override). Corners need no special entity, but the corner tile must face the new way: end a run one tile before the corner and start the next run on the corner tile. (A run that ends on the corner leaves it facing the old way, and it outputs past the next run.)
- copy repeats entities you placed (a lane, a splitter stage, a cell) with the wires among them; created_entities in the result are the new entity_numbers.

## Splitters
- A splitter is 2 tiles across the flow and 1 along it, so its centre is a whole number across the flow and .5 along it.
- It takes evenly from its two inputs and spreads evenly over its two outputs; when one output is blocked, everything goes to the other. Lanes are kept: left-lane items stay on the left lane.
- input_priority and output_priority are "left" or "right". filter names an item: that item goes to the priority output side and everything else to the other.
- For balancers, read get_guide balancers and check with check_balancer.

## Following a line
- trace_belt follows a line from one entity: every step, side-loads with the lane they fill, belts that join, and how it ends (an open end, a blocked one, a splitter with what each half feeds, a loop). Use it instead of reading belts tile by tile; upstream: true follows it back to where it starts.

## Checking a proposal
- The proposal result lists refused ops, the entity_number each place created, the diff, and warnings_after (overlap, dangling-belt, underground-unpaired, underground-too-far).
- The read tools read the document unless you pass draft: true, which reads the document plus your open proposal: get_ascii_map, query_entities, trace_belt and check_balancer with draft: true show what you proposed.
- Fix what is wrong in one follow-up propose_edits.`

const SUB_BLUEPRINTS = `# Sub-blueprints

A sub-blueprint **instance** is a library blueprint (or one of its variants) placed into this blueprint. Its entities are ordinary entities here: they export, analyse and simulate like any other. The editor remembers where they came from, so it can update them when the source changes. The context block says how many instances the blueprint has.

## Locked
- The entities of an instance (its members) are locked. An entity op that changes a member is refused with "Part of sub-blueprint <title>. Edit the source, or detach it.": settings, recipe, modules, quality, moving, turning or deleting it, a wire between two members of one instance, and tiles on the cells the instance placed.
- An instance moves, turns, mirrors and is deleted only as a whole, with the instance ops below.

## Finding them
- list_instances gives each instance's id, title, bounding box and placement; list_instances with an id adds its members' entity_numbers.
- query_entities lists the instances among the entities of the page (instances: id, title, entities, the members' entity_numbers on that page), and get_entity gives an entity's instance. Leave those entities out of your entity ops.
- Allowed: a wire between a member and an entity outside the instance, and any edit to the blueprint's own entities. A place over an instance keeps the members, and the new entity is left out where they stand.

## Placing one
1. search_library finds the blueprints and variants you can place: id, title, variant_of, and a summary (box and size in the source's own coordinates, entity counts, parameters by index). Skip entries marked cannot_place.
2. Pick a free spot (get_ascii_map), then propose_edits with place_instance { entry, x, y, turns?, mirror?, parameters? }. x, y is the offset in whole tiles: the source's box, turned, moves by x, y. The result gives the new instance id and its entity_numbers (created_entities).
3. Check with draft: true reads: list_instances and query_entities show the placed instance and its members.

## Changing instances
- move_instance { id, dx, dy }, rotate_instance { id, turn }, mirror_instance { id, axis } and delete_instance { id } work on the whole instance, its tiles too.
- swap_instance { id, entry } changes its source to the base or another variant of the same base; update_instance { id } brings an out-of-date instance up to date with its source.
- set_instance_parameters { id, parameters } gives one instance values or names of its own, by the source's parameter index ([{ index, value?, name? }]; null for a value or name goes back to the source's); parameters: null drops them all.
- detach_instance { id } turns it into plain entities for good and ends the link to the source. Ask the user first, and never suggest it as the easy way out.
- An instance placed in this proposal can be named by its id in later ops of the same proposal.

## Working with instances
- When the fix belongs inside an instance, say so: the user opens its source from the library, changes it and saves, and the editor offers to update every blueprint that uses it.
- Do not use propose_import on a blueprint with instances: replacing the blueprint keeps only the instances it can find again whole, and drops the links of the rest.

## Parameters
- Placeholders are shared: an instance's parameter-1 is this blueprint's parameter-1, so the game asks for it once for every instance that uses it. A variant that renames the placeholder, or own parameters set on one instance, give an instance a parameter of its own.
- The blueprint lists the parameters of its instances like its own (get_parameters). See get_guide parameters.`

const VARIANTS = `# Variants

A **variant** is a library blueprint worked out from a **base** blueprint. It stores only what it changes: parameter values, parameter names, formulas, formula variables and dependencies, settings of specific entities (a station name, say), and its own label, description and icons. Which entities there are, where they stand, their wires and tiles always come from the base, so a fix to the base reaches every variant. The context block says when the document is a variant and names its base.

## Reading
- The read tools show the resolved blueprint: the base with the variant's changes. get_document_info gives the base's title in variant_of and the entities the variant leaves out in excluded; get_parameters shows the entries as the variant resolves them.

## Changing a variant
propose_edits with these ops; every other op, and propose_import, is refused:
- set_parameter { index, change }: value, number, name, variable, formula or relation of the variant's own. clear_parameter { index, field } follows the base again (field: value, also for a number, name, variable, formula or relation).
- set_recipe, set_quality, set_modules and set_property give entities settings of the variant's own (a station name: set_property with key station). clear_variant_entity { entities } gives them the base's settings again.
- delete { entities } leaves entities out of the variant; the base keeps them. include_entities { entities } brings them back, by their entity_number in the base: from excluded in get_document_info or in the delete's result.
- set_variant_meta { field, value }: label, description or icons; null follows the base again.

Leaving entities out numbers the rest again. All ops of one call use the numbers from before that call. Before a later call names entities, read them again with draft: true. A result gives each op's entities as the draft numbers them.

## What needs the base
- Adding, moving or turning entities, wires and tiles; adding, removing or moving parameters, and whether the game asks for one. Tell the user to open the base ("Open base" in the bar above the canvas), change it and save; every variant follows.
- A copy that differs in layout is a separate blueprint, not a variant.

## How values resolve
- Number values stay parameters: the game still asks for them on placement, with the variant's value filled in.
- Id values (a signal, item, fluid or recipe) are written into the entities, because the game cannot pre-fill an id parameter. The entry stays listed but unticked, so the game does not ask for it.
- An id value can be another placeholder (parameter-1), which renames the parameter; this is how variants of one base get parameters of their own in a grid.
- A value the variant does not set follows the base, so a change to the base's value reaches it.
- A variant value that no longer matches anything in the base is an orphan; the Parameters section lists it with a warning.`

const PARAMETERS = `# Parameters

A blueprint's parameters list makes it reusable: when the user places it in the game, the game asks for the parameter values. get_parameters lists the entries in order and the entity_numbers whose settings use each. See get_guide variants and get_guide sub-blueprints for how the editor builds on them.

## Id parameters
- They stand for a signal, item, fluid or recipe. In the entity settings a placeholder, parameter-0 to parameter-9, takes the real name's place: a recipe, a filter, a circuit condition's signal, rich text such as a station name [item=parameter-0].
- The entry's id is the placeholder (or a real signal); name is what the game shows. "parameter": false lists it without asking for it.
- A dependency makes one id parameter the ingredient or product of another's recipe (ingredient-of, product-of and their item- and fluid- kinds). Dependencies and formulas can only point at entries above them in the list.

## Number parameters
- They are matched by value: the literal (say 3 for a train limit) is written in the settings that use it, and placing the blueprint replaces every setting holding that value. Two different settings that must not change together need different values.
- "not-parametrised": true lists a number without asking for it.
- A formula computes a number from other parameters: pN_s is the stack size, pN_t the crafting time, pN_r the rocket capacity and pN_i1 … pN_i6 the ingredient counts of the parameter whose placeholder is parameter-N. A variable name lets other formulas use a number entry (Train Size with variable ts, Maximum = 4*ts).

## Editing
- Keep placeholders when you change an entity that uses one, and keep a number setting's value when it is a parameter, or the setting stops following the parameter.
- An entry a sub-blueprint instance holds is changed in its source, or with set_instance_parameters; ops on it here are refused.

## Changing the list
1. get_parameters: the entries by index, and addable, the signals and amounts in the settings that are no parameter yet.
2. propose_edits with these ops:
   - set_parameter { index, change }: change is one of value (id entries: { name, type? }), number, asked, name, variable, formula (number entries) or relation ({ kind, of } or null; id entries). A value or number is written into every setting that uses the entry.
   - add_parameter { target }: a signal name or an amount from addable. A signal is replaced by a free placeholder wherever it is used; an amount covers every setting that holds it.
   - remove_parameter { index }: the settings stay as they are, so a placeholder left in them has no entry any more. Fill in a value first.
   - move_parameter { index, to }: put an entry above the formulas and dependencies that read it.
   - clear_parameter { index, field }: only on a variant, where set_parameter (without asked) and this are the only parameter ops (get_guide variants).
3. Ops run in order and each index is the one after the ops before it. A result gives the entry's parameter_index after the op, so name, variable or formula ops can follow an add_parameter.
4. Read the warnings (two entries with one value or variable, a formula that reads something not above it), then check with get_parameters draft: true.`

const BALANCERS = `# Balancers

A balancer is a splitter network that takes N input belts to M output belts.
- **Balanced:** every input spreads evenly over every output, so each output carries an equal share of every input.
- **Throughput-unlimited (TU):** any k inputs can fill any k outputs completely; a balanced network can still choke when only some inputs or outputs are in use.

## Always check, never reason it out alone
- check_balancer with the balancer's area (or entity_numbers) returns its inputs and outputs, shares[i][o], all_reach_all, balanced, and throughput_unlimited with failing input and output sets. Run it on the current design first, then after each change with draft: true.
- Report what it says, including notes and failures. Do not call a design balanced or TU unless check_balancer says so.
- Its model: whole belts (no lanes); splitters split evenly, an output priority sends everything to its side; a splitter half with nothing in front fills up and blocks, unless both halves of a last splitter are open (two outputs). Designs that only balance when outputs back up can read uneven shares; say so rather than "fixing" them.

## Start from a template
- find_balancer gives a known-good layout for inputs → outputs (tu: true for throughput-unlimited; max_width, max_length; belt for the tier) at an origin and flow direction. It returns place ops, the area, the input and output belts, and its check_balancer result.
- Check the area is free (get_ascii_map), then propose its ops in one propose_edits together with the belts that join its inputs and outputs, and run check_balancer with draft: true on the area.
- Templates cover most sizes up to 8 belts per side, plain and TU, but not all (none yet for 6 → 6 or a TU 8 → 8, for example). found: false means a size without a template, or limits (max_width, max_length, the tier's underground reach) that no template meets; it lists the sizes there are. Then ask before you relax a limit, use a larger template with inputs or outputs left unused only if the user agrees, or build it by hand as below.

## Building blocks
- 2 → 2: one splitter; balanced and TU.
- N → N for N a power of two: stages of N/2 splitters, each stage pairing belts that the stages before have not yet mixed. Belts cross between stages with underground belts; crossings of one prototype must not overlap in a line, so weave with another tier or shift a row.
- A balanced N → N followed by another balanced N → N is the usual way to make it throughput-unlimited; check it.
- Other sizes: build the next larger power of two and feed the unused outputs back to the unused inputs (a loop), or use fewer outputs; check the result.
- Splitters keep lanes: a balancer does not balance lanes. Lane balancing needs side-loading (get_guide belts).

## Changing a balancer (flatter, shorter, other size)
1. get_ascii_map and query_entities detail "full" of the area; check_balancer to record the current shares and TU result.
2. If find_balancer has a template of the new size that fits, use it. Otherwise plan the new stage layout in words first: which belts each stage pairs and where belts cross. If it needs many crossings, tell the user the trade-off and ask before you build it.
3. Propose it in one propose_edits, also for a new balancer in unused space; propose_import replaces the whole blueprint, so use it only when the blueprint is empty or the user wants it replaced. Then check_balancer with draft: true.
4. Fix failures in one follow-up: a failure lists the inputs and outputs that cannot carry full belts, which points at the stage that does not mix them. Stop after two rounds and report what is left.`

const CIRCUITS = `# Circuits

## Wires and networks
- Red and green wires make separate networks. Every entity output on a network adds up; a signal whose value is 0 is absent. Values are 32-bit integers and wrap on overflow.
- Wire connectors (connect_wire): 1 red, 2 green; on arithmetic and decider combinators 1 and 2 are the input side and 3 (red) and 4 (green) the output side, so a combinator's input and output are different networks unless a wire joins them. Poles carry red and green wires too; 5 is copper.
- Wire reach comes from the prototypes: warnings_after reports wire-out-of-reach.
- Every combinator adds one tick of delay: an input change shows on its output one tick later.

## Combinators
- Read an existing combinator with query_entities detail "full" before you write one, and copy its control_behavior shape: field names differ between combinator types.
- Arithmetic: a signal or a constant, an operation (* / + - % ^ << >> AND OR XOR), a signal or a constant, and an output signal. Each as an input runs the operation per signal; Each as the output keeps every result on its own signal, a specific output sums them. Division truncates toward zero; dividing by zero gives 0.
- Decider: a list of conditions joined with AND and OR, where AND binds tighter than OR; each condition compares a signal (or Each, Anything, Everything) with a constant or another signal, on the networks it selects. Outputs are a list: a signal with its input count, or a constant (1 by default). Everything is true without inputs, Anything is false without inputs.
- Selector: select by index (sorted), count inputs, random input, stack size, time.
- Constant: sections of signals, on while is_on is not false.
- Entities with a circuit condition (inserters, belts, lamps, assemblers, train stops, rail signals, power switches) read the red and green networks summed; reading options (chest contents, hand, belt contents, train contents) put values onto their networks.

## Patterns
- **Clock:** a decider with "T < period, output T (input count)", its output wired back to its input, plus a constant combinator giving T = 1 on that input: T counts up every tick and starts again at the period.
- **Change pulse:** wire signal X straight onto a network and also through an arithmetic "X * -1": the network shows X − (X one tick ago), so it is non-zero only in the tick X changes.
- **Latch with two thresholds (backup power, refuelling):** one decider with "A < low OR (S > 0 AND A < high)", output S = 1, its output wired back to its input on the colour that also carries A: S turns on below low and stays on until A reaches high. Drive the switch, pump or inserter with "S > 0".
- **Memory:** a decider with "M ≠ 0, output M (input count)", output wired back to input: it holds M. A new pulse of M adds to what it holds, so it also works as a counter; to replace the value, first send minus the held value, or add a reset condition that blocks the output for a tick.
- **Pass one signal:** arithmetic "X * 1 → X" (or "+ 0") on its own output network, to take X off a busy network and isolate the two sides.

## Checking
- explain_network on one entity gives the networks it is on: each member, which combinator side is wired, what it sends and reads, its settings, and the signals carried. Start there instead of reading wires.
- get_analysis circuits lists every network and entity setting in the blueprint.
- sim_run runs the circuit headless from tick 0: give a scenario with sources for readings (chest contents, accumulator charge) and watches on the signals that matter, then read the change points. Run it with draft: true on what you proposed before you finish (without draft it runs the document, not your proposal), and say what it showed.
- propose_breakpoints gives the user watches and breakpoints for their own debug session; propose_scenario a scenario to run.`

const TRAINS = `# Trains

## Rails, stops and signals
- Rails sit on a 2-tile grid: copy positions from rails already in the blueprint and move them by even numbers of tiles.
- A train stop stands beside the track on the right-hand side of the direction trains travel; a train stops with its front at the stop. Signals also go on the right-hand side of the direction they control.
- Signal rule: chain signal into an intersection or a stacker exit, rail signal out of it. A block a train waits in must be at least as long as the train, so it does not stand across an intersection.
- Stackers: parallel waiting lanes before a station, entered and left through chain signals, each lane a block as long as the train.

## Loading and unloading
- Measure the wagon pitch (locomotive and wagon spacing) from a station or train already in the blueprint; the tools do not give it otherwise, so with nothing to measure ask the user (7 tiles in the base game). Build one wagon's worth and repeat it with the same spacing.
- An inserter reaches the wagon from the tiles along its length, on both sides; one inserter per tile, with a chest behind it as a buffer, is the usual full layout.
- Unloading onto belts: each wagon's inserters fill chests, other inserters move chests onto belts; merge the belts so every wagon feeds the output, and use trace_belt to check every chest line reaches it.
- Even loading or unloading across wagons: each inserter should act only on its own chest compared with the average of all chests. Build it with the chests wired together into an arithmetic "Each / -N" (N = the number of chests), and wire each inserter so that it sees its own chest plus that negative average and nothing else; enable it while the item is ≤ 0 (loading: its chest holds no more than the average) or ≥ 0 (unloading: no less). Use ≤ and ≥, not < and >: with strict tests every inserter stops when all chests are equal. This wiring is easy to get wrong: check it with sim_run draft: true (sources for the chest contents, watches on two inserters) before you finish.

## Circuit control of a station
- Train limit: the stop's set_trains_limit takes the limit from a signal (L by default). A provider reads its chests and divides the contents by one train's load; a requester subtracts the contents from the buffer's capacity first and divides that free space by one train's load. Send the result (arithmetic combinators) to the stop as L, so trains come only when a full load is there (provider) or there is room for one (requester).
- The stop can read the stopped train's cargo, the stopped train (T) and the trains on the way (C), and send its input signals to the train for leave conditions.
- sim_run simulates train stops with scenario trains (arrivals, leave conditions, held trains): use it to check limits, priorities and enable conditions.

## Schedules
- A blueprint keeps train schedules in its top-level schedules list, tied to its locomotives. The tools do not show schedules yet, so you cannot read or change them: tell the user what to set.
- propose_import replaces the whole layout, schedules included, so a redesign through it loses them. On a blueprint with trains, use propose_edits.
- Keep station names exactly as written, rich text included: schedules and other stations refer to them.`

export const GUIDES = {
  belts: {
    title: 'Belts',
    summary: 'lanes, corners and side-loading, underground pairs, splitter settings',
    body: BELTS
  },
  balancers: {
    title: 'Balancers',
    summary:
      'balanced vs throughput-unlimited, find_balancer templates, building blocks, check_balancer',
    body: BALANCERS
  },
  circuits: {
    title: 'Circuits',
    summary: 'wires and connectors, combinator rules, common patterns, checking with sim_run',
    body: CIRCUITS
  },
  trains: {
    title: 'Trains',
    summary: 'stops and signals, loading and unloading, train limits from circuits',
    body: TRAINS
  },
  'sub-blueprints': {
    title: 'Sub-blueprints',
    summary:
      'locked instances of library blueprints: placing, moving, updating them, editing around them',
    body: SUB_BLUEPRINTS
  },
  variants: {
    title: 'Variants',
    summary: 'blueprints worked out from a base; what a variant can change',
    body: VARIANTS
  },
  parameters: {
    title: 'Parameters',
    summary: 'id and number parameters, placeholders, formulas and dependencies',
    body: PARAMETERS
  }
} as const satisfies Record<string, Guide>

export type GuideTopic = keyof typeof GUIDES
export const GUIDE_TOPICS = Object.keys(GUIDES) as [GuideTopic, ...GuideTopic[]]

/** The index lines of the system prompt: "- belts: lanes, …". */
export function guideIndex(): string {
  return GUIDE_TOPICS.map((topic) => `- ${topic}: ${GUIDES[topic].summary}`).join('\n')
}
