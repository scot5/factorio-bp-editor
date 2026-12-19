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

## Splitters
- A splitter is 2 tiles across the flow and 1 along it, so its centre is a whole number across the flow and .5 along it.
- It takes evenly from its two inputs and spreads evenly over its two outputs; when one output is blocked, everything goes to the other. Lanes are kept: left-lane items stay on the left lane.
- input_priority and output_priority are "left" or "right". filter names an item: that item goes to the priority output side and everything else to the other.
- In a balancer every input must reach every output through splitters; keep that when you change one, and trace each input's path before you propose.

## Checking a proposal
- The read tools (get_ascii_map, query_entities, get_analysis) read the document, not the proposal: they show nothing you proposed until the user accepts it.
- Check a proposal with its result instead: results (refused ops and the entity_number each place created), the diff, and warnings_after with overlap, dangling-belt, underground-unpaired and underground-too-far. Fix them in one follow-up propose_edits.`

const SUB_BLUEPRINTS = `# Sub-blueprints

A sub-blueprint **instance** is a library blueprint (or one of its variants) placed into this blueprint. Its entities are ordinary entities here: they export, analyse and simulate like any other. The editor remembers where they came from, so it can update them when the source changes. The context block says how many instances the blueprint has.

## Locked
- The entities of an instance (its members) are locked. An op that changes a member is refused with "Part of sub-blueprint <title>. Edit the source, or detach it.": settings, recipe, modules, quality, moving, turning or deleting it, a wire between two members of one instance, and tiles on the cells the instance placed.
- An instance moves, turns, mirrors and is deleted only as a whole, by the user; your tools cannot do that yet.

## Finding them
- list_instances gives each instance's id, title, bounding box and placement; list_instances with an id adds its members' entity_numbers.
- query_entities lists the instances among the entities of the page (instances: id, title, entities, the members' entity_numbers on that page), and get_entity gives an entity's instance. Leave those entities out of your ops.
- Allowed: a wire between a member and an entity outside the instance, and any edit to the blueprint's own entities. A place over an instance keeps the members, and the new entity is left out where they stand.

## Working with instances
- Change what is around the instances with propose_edits. Leave the members alone.
- When the fix belongs inside an instance, say so: the user opens its source from the library, changes it and saves, and the editor offers to update every blueprint that uses it.
- Never suggest Detach as the easy way out: it turns the instance into plain entities and drops the link for good. Mention it only when the user wants this copy to differ from the source.
- Do not use propose_import on a blueprint with instances: replacing the blueprint keeps only the instances it can find again whole, and drops the links of the rest.

## Parameters
- Placeholders are shared: an instance's parameter-1 is this blueprint's parameter-1, so the game asks for it once for every instance that uses it. A variant that renames the placeholder, or own parameters the user sets on one instance, give an instance a parameter of its own.
- The blueprint lists the parameters of its instances like its own (get_parameters). See get_guide parameters.`

const VARIANTS = `# Variants

A **variant** is a library blueprint worked out from a **base** blueprint. It stores only what it changes: parameter values, parameter names, formulas, formula variables and dependencies, settings of specific entities (a station name, say), and its own label, description and icons. Which entities there are, where they stand, their wires and tiles always come from the base, so a fix to the base reaches every variant. The context block says when the document is a variant and names its base.

## What you can do
- The read tools show the resolved blueprint: the base with the variant's values filled in. get_document_info gives the base's title in variant_of; get_parameters shows the entries as the variant resolves them.
- Write tools are refused on a variant ("This is a variant: change its parameters or entity settings, or edit the base."). Explain instead, and tell the user what to change:
  - a value, name or formula: the variant's Parameters section;
  - a layout change (entities, positions, wires, tiles): open the base ("Open base" in the bar above the canvas), change it and save; every variant follows;
  - a copy that differs in layout is a separate blueprint (Save as new), not a variant.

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
- You cannot change the parameters list itself; the user does that in the Parameters section.`

export const GUIDES = {
  belts: {
    title: 'Belts',
    summary: 'lanes, corners and side-loading, underground pairs, splitter settings',
    body: BELTS
  },
  'sub-blueprints': {
    title: 'Sub-blueprints',
    summary: 'locked instances of library blueprints, what you may edit around them',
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
