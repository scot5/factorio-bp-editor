import { z } from 'zod'
import type { AnalysisResult } from '../analysis'
import {
  formatVersion,
  isJsonObject,
  rootKind,
  unpackVersion,
  type BlueprintEnvelope,
  type JsonObject
} from '../codec'
import {
  layoutBlueprint,
  rootNode,
  type Blueprint,
  type BlueprintEntity,
  type BlueprintLayout,
  type EnvelopeNode
} from '../model'
import {
  dbPrototypeLookup,
  fallbackPrototypeLookup,
  type PrototypeDb,
  type PrototypeLookup
} from '../prototypes'
import { richTextToPlain } from '../richtext'
import {
  BreakpointSchema,
  MAX_HEADLESS_TICKS,
  MAX_WATCHES,
  OverrideSchema,
  parseScenario,
  SignalAtSchema,
  type Breakpoint,
  type HeadlessRequest,
  type HeadlessResult,
  type Scenario,
  type Watch,
  type WatchProposal
} from '../sim'
import type { ExcludedEntity } from '../variants'
import type { Instance } from '../subbp'
import { BeltToolRefused, checkBalancerTool, findBalancerTool, traceBeltTool } from './belt-tools'
import { CircuitToolRefused, explainNetworkTool } from './circuit-tools'
import { GUIDE_TOPICS, GUIDES } from './guides'
import { blueprintFromJson, blueprintFromString, IMPORT_BLUEPRINT, ImportRefused } from './import'
import { MAX_LIBRARY_PAGE, searchLibrary, type LibraryToolHost } from './library-search'
import { AGENT_OP, type AgentOp } from './ops'
import { addableRows, instanceRows, instancesAmong, memberIndex, parameterRows } from './structures'

/**
 * The read tools of the blueprint MCP server (docs/spec/07-agent-acp.md § Blueprint tools).
 * Pure functions of the document the agent's session belongs to; the renderer
 * runs them against the live store when the main process forwards a call.
 * Results are small, plain JSON with snake_case keys, as the model sees them.
 */

/**
 * What a tool can see of one open document. A document is one blueprint or
 * planner (08 § Folders and books), so the tools take no book path.
 */
export interface ToolContext {
  title: string
  envelope: BlueprintEnvelope
  /** Selected entity indexes in the blueprint (empty when the document is not shown). */
  selection: readonly number[]
  db: PrototypeDb | null
  /** Runs the analysis (in the renderer: the Web Worker). */
  analyse(blueprint: Blueprint): Promise<AnalysisResult>
  /** The document's proposal (write tools); absent where proposals are not supported. */
  proposals?: ProposalHost
  /**
   * A PNG of the canvas, when the user allows screenshots and the document is
   * on screen; absent otherwise (`render_snapshot` then fails with `disabled`).
   */
  snapshot?: () => Promise<ToolImage>
  /** The circuit debugger (09 § Agent access); absent where it is not available. */
  sim?: SimToolHost
  /** The blueprint's sub-blueprint instances (11 § Instance); absent when it has none. */
  instances?: readonly Instance[]
  /** Only for a variant document: its base's title (10). */
  variantOf?: string
  /** Only for a variant document: the base entities it excludes (10 § Excluded entities). */
  excluded?: readonly ExcludedEntity[]
  /** The library, for `search_library`; absent: the tool lists nothing. */
  library?: LibraryToolHost
}

/** What the `sim_*` tools see of the circuit debugger. */
export interface SimToolHost {
  /** The blueprint's saved debug config. */
  config(): {
    scenarios: readonly Scenario[]
    active: string | null
    breakpoints: readonly Breakpoint[]
    watches: readonly Watch[]
  }
  /** A separate headless run from tick 0; rejects with a `timeout` ToolError past the deadline. */
  run(blueprint: Blueprint, request: HeadlessRequest): Promise<HeadlessResult>
  /** The user's debug session of this document, if one is running; plain JSON. */
  session(): unknown
  /**
   * Config proposals (write tools): replace the document's open config
   * proposal; nothing changes until the user accepts. Resolve to the tool
   * result; a ToolError refuses.
   */
  proposeScenario(scenario: Scenario, summary: string): unknown
  proposeBreakpoints(
    breakpoints: readonly Breakpoint[],
    watches: readonly WatchProposal[],
    summary: string
  ): unknown
}

/** Builds the proposal the user reviews (07 § Write tools); nothing changes the document. */
export interface ProposalHost {
  /** Adds ops to the proposal; resolves to the tool result (per-op results, diff, warnings). */
  edits(ops: AgentOp[], summary: string): Promise<unknown>
  /** Replaces the proposal with a whole new blueprint from a blueprint string. */
  /** Replaces the proposal with a whole new blueprint (its payload, as `propose_import` built it). */
  importBlueprint(blueprint: JsonObject, summary: string): Promise<unknown>
  discard(): unknown
  /**
   * The document plus the open edits or import proposal, with the sub-blueprint
   * instances that hold in it (an edits draft keeps the document's; an import
   * draft has none until Accept relinks them); null when none is open.
   */
  draft?(): { envelope: BlueprintEnvelope; instances?: readonly Instance[] } | null
}

export type ToolErrorCode =
  | 'invalid-input'
  | 'unknown-tool'
  | 'no-document'
  | 'not-a-blueprint'
  | 'stale-entity'
  | 'unknown-prototype'
  | 'no-game-data'
  | 'too-large'
  | 'disabled'
  | 'timeout'
  | 'internal'

export type ToolResult =
  | { ok: true; data: unknown; image?: ToolImage }
  | { ok: false; code: ToolErrorCode; message: string }

/** An image a tool returns besides its data (`render_snapshot`). */
export interface ToolImage {
  /** Base64 without a data: prefix. */
  data: string
  mimeType: 'image/png'
}

/** A failure the agent can act on; `runTool` turns it into an `ok: false` result. */
export class ToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string
  ) {
    super(message)
  }
}

/** Most entities one `query_entities` page returns. */
export const MAX_QUERY_LIMIT = 500
/** Longest list kept in a `get_analysis` result; longer lists are cut and flagged. */
export const MAX_REPORT_LIST = 200
/** Largest `get_ascii_map` area, in tiles per side. */
export const MAX_MAP_SIDE = 150
/** Longest blueprint string `propose_import` takes. */
export const MAX_IMPORT_LENGTH = 8 * 1024 * 1024

const area = z
  .object({ left: z.number(), top: z.number(), right: z.number(), bottom: z.number() })
  .describe('Tile area: left/top inclusive, right/bottom exclusive.')

/** A watch as the agent gives it: no colour (the app picks one). */
const watchInput = z.object({
  id: z.string().min(1).max(100),
  label: z.string().max(500).optional(),
  target: SignalAtSchema
})

const summary = z.string().min(1).max(4000).describe('What it is for and why, for the user')

/** On read tools: read the draft (the document plus the open proposal) instead of the document. */
const draft = z
  .boolean()
  .optional()
  .describe('true: read the open proposal’s draft (the document plus your proposed edits) instead.')

const REPORTS = ['inventory', 'production', 'logistics', 'power', 'circuits', 'validation'] as const

export const TOOL_INPUTS = {
  get_document_info: z.object({}),
  get_blueprint_summary: z.object({ draft }),
  query_entities: z.object({
    name: z.string().optional().describe('Exact prototype name, e.g. "assembling-machine-2".'),
    type: z.string().optional().describe('Prototype type, e.g. "inserter" (needs game data).'),
    area: area.optional(),
    recipe: z.string().optional(),
    has_warning: z
      .union([z.boolean(), z.string()])
      .optional()
      .describe('true: entities with any validation warning; a string: that warning code.'),
    detail: z
      .enum(['compact', 'full'])
      .optional()
      .describe(
        'compact (default): number, name, position, direction, quality, recipe. full: every key of the blueprint JSON (underground type, splitter priorities, filters, control_behavior, …) and the wires between the listed entities.'
      ),
    offset: z.int().nonnegative().optional(),
    draft,
    limit: z.int().positive().max(MAX_QUERY_LIMIT).optional()
  }),
  get_entity: z.object({ entity_number: z.int().positive(), draft }),
  get_analysis: z.object({ report: z.enum(REPORTS), draft }),
  get_ascii_map: z.object({ area: area.optional(), legend: z.boolean().optional(), draft }),
  lookup_prototype: z.object({ name: z.string().min(1) }),
  get_guide: z.object({ topic: z.enum(GUIDE_TOPICS) }),
  list_instances: z.object({
    id: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe('One instance’s id: also lists its members’ entity_numbers.'),
    draft
  }),
  get_parameters: z.object({ draft }),
  search_library: z.object({
    query: z
      .string()
      .max(200)
      .optional()
      .describe('Text in the title, description, folder or base title; omit to list all.'),
    kind: z.enum(['blueprint', 'variant']).optional(),
    offset: z.int().nonnegative().optional(),
    limit: z.int().positive().max(MAX_LIBRARY_PAGE).optional()
  }),
  trace_belt: z.object({
    entity_number: z.int().positive(),
    upstream: z.boolean().optional().describe('Follow the line back to where it starts instead.'),
    draft
  }),
  explain_network: z.object({ entity_number: z.int().positive(), draft }),
  check_balancer: z.object({
    area: area.optional(),
    entity_numbers: z
      .array(z.int().positive())
      .max(10_000)
      .optional()
      .describe(
        'Only these entities (with area: those in both). Omit both for the whole blueprint.'
      ),
    draft
  }),
  find_balancer: z.object({
    inputs: z.int().positive().max(64),
    outputs: z.int().positive().max(64),
    tu: z.boolean().optional().describe('true: only throughput-unlimited designs.'),
    max_width: z.int().positive().optional().describe('Most tiles across the flow.'),
    max_length: z.int().positive().optional().describe('Most tiles along the flow.'),
    belt: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Transport belt name for the tier, e.g. "fast-transport-belt" (default "transport-belt"); the underground belt and splitter follow it.'
      ),
    origin: z
      .object({ x: z.int(), y: z.int() })
      .describe('Top-left tile of the area the balancer takes.'),
    direction: z
      .union([z.literal(0), z.literal(4), z.literal(8), z.literal(12)])
      .optional()
      .describe('Which way items flow through it: 0 north (default), 4 east, 8 south, 12 west.')
  }),
  get_selection: z.object({}),
  render_snapshot: z.object({}),
  propose_edits: z.object({
    ops: z.array(AGENT_OP).min(1).max(1000),
    summary: z.string().min(1).max(4000).describe('What the edits do and why, for the user')
  }),
  propose_import: z.object({
    blueprint: IMPORT_BLUEPRINT.optional(),
    string: z
      .string()
      .min(1)
      .max(MAX_IMPORT_LENGTH)
      .optional()
      .describe('A blueprint string (0eN…), only one the user gave you. Give blueprint or string.'),
    summary: z.string().min(1).max(4000)
  }),
  discard_proposal: z.object({}),
  sim_get_config: z.object({}),
  sim_run: z.object({
    scenario: z
      .unknown()
      .optional()
      .describe('A whole scenario (as sim_get_config returns them). Omit both for none.'),
    scenario_id: z.string().optional().describe('The id of one of the blueprint’s scenarios.'),
    ticks: z.int().positive().max(MAX_HEADLESS_TICKS).describe('Ticks to run (60 per second).'),
    watches: z.array(watchInput).max(32).optional(),
    breakpoints: z.array(BreakpointSchema).max(32).optional(),
    overrides: z.array(OverrideSchema).max(1000).optional(),
    draft
  }),
  sim_get_session: z.object({}),
  propose_scenario: z.object({
    scenario: z.unknown().describe('A whole scenario; one with an existing id replaces it.'),
    summary
  }),
  propose_breakpoints: z.object({
    breakpoints: z.array(BreakpointSchema).max(32),
    watches: z.array(watchInput).max(MAX_WATCHES).optional(),
    summary
  })
} as const

/** Tools that build proposals; all others only read. */
export const WRITE_TOOLS: ReadonlySet<string> = new Set([
  'propose_edits',
  'propose_import',
  'discard_proposal',
  'propose_scenario',
  'propose_breakpoints'
])

export type ToolName = keyof typeof TOOL_INPUTS
export const TOOL_NAMES = Object.keys(TOOL_INPUTS) as ToolName[]

export const TOOL_DESCRIPTIONS: Readonly<Record<ToolName, string>> = {
  get_document_info:
    'The open document, one blueprint or planner: kind, label, description, entity count, game version, and the loaded game data and mods.',
  get_blueprint_summary:
    'Bounding box, entity and tile counts by name, wire count and validation warning counts of the blueprint.',
  query_entities:
    'Entities matching all given filters (name, type, area, recipe, warning), paged with offset and limit. detail "full" gives their whole blueprint JSON and the wires among them in one call: use it with an area to read a layout instead of many get_entity calls.',
  get_entity:
    'One entity by entity_number: its full blueprint JSON, prototype facts (size, footprint, stats) and its warnings.',
  get_analysis:
    'One analysis report: inventory, production, logistics, power, circuits or validation. Rates are per second. Long lists are cut and flagged truncated.',
  get_ascii_map:
    'A text map, one character per tile (row 0 is the top), with a legend of entity names. Use it to reason about layout.',
  lookup_prototype:
    'Prototype facts from the loaded game data: entity size and stats, item, recipe ingredients and results.',
  get_guide:
    'The guide for one topic of the index in your instructions: the rules and editor features for working on it. Read it once per session before working on that topic.',
  list_instances:
    'The blueprint’s sub-blueprint instances: id, title, source entry, placement, bounding box, entity and tile counts, and whether it has own parameters. With id, that instance only, with its members’ entity_numbers. Members are locked (get_guide sub-blueprints).',
  search_library:
    'The library blueprints and variants you can place as sub-blueprints (place_instance): id, title, kind, folder, variant_of, and a summary read from each: entity and tile counts, box and size in the source’s own coordinates, entity counts by name, and its parameters by index. Entries you cannot place here are marked cannot_place. Paged with offset and limit (default 20). Never a string.',
  get_parameters:
    'The blueprint’s parameter entries in order (id or number, placeholder, name, value, formula, variable, dependency, whether the game asks for it), the entity_numbers whose settings use each, and addable: the signals and amounts in the settings that add_parameter can make a parameter (get_guide parameters).',
  trace_belt:
    'Follows a belt line from a belt, underground belt or splitter: each step (entity_number, kind, position, direction), the belts that side-load onto it with the lane they fill, belts that join it, and how it ends (open or blocked end, splitter with what each half feeds, loop; upstream: start or merge). Use it instead of reading belts tile by tile.',
  explain_network:
    'The red and green circuit networks an entity is on: per network its members (entity_number, name, which side of a combinator is wired, the signals each sends, whether it reads the network, its settings as text) and the signals it carries with their senders. Use it instead of rebuilding networks from wires (get_guide circuits).',
  check_balancer:
    'Checks the splitter network in an area (or given entities): its inputs and outputs, shares[i][o] (the part of input i reaching output o), whether every input reaches every output, whether it is balanced, and whether it is throughput-unlimited (any k inputs can fill any k outputs). Whole belts, no lanes. Run it before proposing a balancer and after every change (get_guide balancers).',
  find_balancer:
    'A known-good balancer layout for inputs → outputs (optionally throughput-unlimited and within a width and length), in the belt tier you name, placed at origin and turned to the flow direction. Returns place ops for propose_edits, the area it takes, its input and output belts, and its check_balancer result. found: false lists the sizes there are. Use it before building a balancer by hand.',
  get_selection: 'entity_numbers the user has selected right now.',
  render_snapshot:
    'A PNG of the canvas as the user sees it (the blueprint, current view). Only available when the user allows screenshots.',
  propose_edits:
    'Propose edits to the blueprint as a list of ops (place, place_line for a straight run of belts, pipes or walls, copy to repeat entities with their wires, delete, move, rotate, mirror, set_recipe, set_quality, set_modules, set_property, set_tiles, connect_wire, disconnect_wire), ops on the blueprint’s parameters by index (set_parameter, add_parameter, remove_parameter, move_parameter; get_guide parameters), and ops on whole sub-blueprint instances by id (place_instance from a search_library entry, move_instance, rotate_instance, mirror_instance, delete_instance, swap_instance, update_instance, set_instance_parameters, detach_instance; get_guide sub-blueprints). On a variant only set_parameter, clear_parameter, the set_ ops on entities, clear_variant_entity, delete (excludes), include_entities and set_variant_meta work (get_guide variants). Entities are named by entity_number. Nothing changes until the user accepts. Calls add to the open proposal; each op is checked and the result lists refused ops, created entity_numbers (created_entities for place_line, copy and place_instance, which also gives the new instance id), the diff and warnings before and after.',
  propose_import:
    'Propose replacing the blueprint with a whole new one (for redesigns): plain blueprint JSON in blueprint, or a blueprint string the user gave you in string. Replaces any open proposal. Nothing changes until the user accepts; the result shows the diff and warnings before and after.',
  discard_proposal: 'Withdraw the open proposal.',
  sim_get_config:
    'The circuit debugger config of the blueprint: its scenarios (with the active one), breakpoints and watches.',
  sim_run:
    'Runs the circuit simulation headless from tick 0 (never the user’s session), at most 36,000 ticks, with a scenario (scenario or scenario_id), watches, breakpoints and extra overrides. Returns watch change points [tick, value], breakpoint hits (pausing ones do not stop the run; tracepoints carry their log line), train events, entities not simulated, unbound scenario parts and the final tick. Lists are cut at 2,000 and flagged truncated. draft: true runs the open proposal’s draft instead of the document.',
  sim_get_session:
    'The user’s circuit debug session of this document, if one is running: its tick, why it paused, the breakpoint hits that paused it, the watch values and the probed entity’s signals. null when none runs.',
  propose_scenario:
    'Propose adding a scenario to the blueprint’s circuit debugger config (or replacing the one with its id). Replaces any open config proposal. Nothing changes until the user accepts; it changes the config, not the blueprint.',
  propose_breakpoints:
    'Propose adding breakpoints and watches (at most 8 watches per blueprint) to the blueprint’s circuit debugger config; an existing id is replaced. Replaces any open config proposal. Nothing changes until the user accepts.'
}

/** Validates `args` and runs the tool; never throws. */
export async function runTool(name: string, args: unknown, ctx: ToolContext): Promise<ToolResult> {
  if (!isToolName(name)) return { ok: false, code: 'unknown-tool', message: `No tool ${name}` }
  const parsed = TOOL_INPUTS[name].safeParse(args ?? {})
  if (!parsed.success) {
    return { ok: false, code: 'invalid-input', message: z.prettifyError(parsed.error) }
  }
  try {
    const target = (parsed.data as { draft?: boolean }).draft ? draftContext(ctx) : ctx
    const data = await RUNNERS[name](target, parsed.data as never)
    if (data instanceof Snapshot) return { ok: true, data: data.info, image: data.image }
    return { ok: true, data }
  } catch (error) {
    if (error instanceof ToolError) return { ok: false, code: error.code, message: error.message }
    return {
      ok: false,
      code: 'internal',
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

/** The context of a `draft: true` read: the draft's envelope and instances, nothing selected. */
function draftContext(ctx: ToolContext): ToolContext {
  const draft = ctx.proposals?.draft?.() ?? null
  if (!draft) {
    throw new ToolError(
      'invalid-input',
      'No proposal is open, so there is no draft to read: leave draft out to read the blueprint.'
    )
  }
  const next: ToolContext = { ...ctx, envelope: draft.envelope, selection: [] }
  delete next.instances
  if (draft.instances?.length) next.instances = draft.instances
  return next
}

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(TOOL_INPUTS, name)
}

type Input<N extends ToolName> = z.infer<(typeof TOOL_INPUTS)[N]>
type Runner<N extends ToolName> = (ctx: ToolContext, args: Input<N>) => unknown

const RUNNERS: { [N in ToolName]: Runner<N> } = {
  get_document_info: documentInfo,
  get_blueprint_summary: blueprintSummary,
  query_entities: queryEntities,
  get_entity: getEntity,
  get_analysis: getAnalysis,
  get_ascii_map: asciiMap,
  lookup_prototype: lookupPrototype,
  list_instances: (ctx, { id }) => {
    const { blueprint } = blueprintOf(ctx)
    const rows = instanceRows(blueprint, ctx.instances ?? [], lookupOf(ctx.db), id)
    if (id !== undefined && rows.length === 0) {
      throw new ToolError('invalid-input', `No instance ${id}. Call list_instances without id.`)
    }
    return { instances: rows }
  },
  get_parameters: (ctx) => {
    const { payload } = blueprintOf(ctx).node
    return {
      parameters: parameterRows(payload),
      // A variant's list comes from its base, so nothing can be added there.
      ...(ctx.variantOf === undefined ? { addable: addableRows(payload) } : {})
    }
  },
  search_library: (ctx, args) => searchLibrary(ctx.library, args, lookupOf(ctx.db)),
  trace_belt: (ctx, { entity_number, upstream }) =>
    beltTool(() =>
      traceBeltTool(blueprintOf(ctx).layout, typeLookup(ctx), entity_number, upstream ?? false)
    ),
  explain_network: async (ctx, { entity_number }) => {
    const { blueprint, layout } = blueprintOf(ctx)
    // The circuits report comes from the analysis worker, as for get_analysis.
    const report = (await ctx.analyse(blueprint)).circuits
    try {
      return explainNetworkTool(layout, lookupOf(ctx.db), report, entity_number)
    } catch (error) {
      if (error instanceof CircuitToolRefused) throw new ToolError(error.code, error.message)
      throw error
    }
  },
  check_balancer: (ctx, args) =>
    beltTool(() => checkBalancerTool(blueprintOf(ctx).layout, typeLookup(ctx), args)),
  find_balancer: (ctx, args) =>
    beltTool(() =>
      findBalancerTool(ctx.db, lookupOf(ctx.db), typeLookup(ctx), {
        inputs: args.inputs,
        outputs: args.outputs,
        origin: args.origin,
        ...(args.tu === undefined ? {} : { tu: args.tu }),
        ...(args.max_width === undefined ? {} : { maxWidth: args.max_width }),
        ...(args.max_length === undefined ? {} : { maxLength: args.max_length }),
        ...(args.belt === undefined ? {} : { belt: args.belt }),
        ...(args.direction === undefined ? {} : { direction: args.direction })
      })
    ),
  get_guide: (_ctx, { topic }) => ({
    topic,
    title: GUIDES[topic].title,
    guide: GUIDES[topic].body
  }),
  get_selection: getSelection,
  render_snapshot: renderSnapshot,
  propose_edits: (ctx, args) => proposalHost(ctx).edits(args.ops, args.summary),
  propose_import: proposeImport,
  discard_proposal: (ctx) => proposalHost(ctx).discard(),
  sim_get_config: (ctx) => {
    blueprintOf(ctx)
    return simHost(ctx).config()
  },
  sim_run: simRun,
  sim_get_session: (ctx) => simHost(ctx).session() ?? null,
  propose_scenario: (ctx, args) => {
    blueprintOf(ctx)
    const parsed = parseScenario(args.scenario)
    if (!parsed.ok) throw new ToolError('invalid-input', parsed.message)
    return simHost(ctx).proposeScenario(parsed.scenario, args.summary)
  },
  propose_breakpoints: (ctx, args) => {
    blueprintOf(ctx)
    if (!args.breakpoints.length && !args.watches?.length)
      throw new ToolError('invalid-input', 'Give at least one breakpoint or watch.')
    return simHost(ctx).proposeBreakpoints(args.breakpoints, args.watches ?? [], args.summary)
  }
}

function simHost(ctx: ToolContext): SimToolHost {
  if (!ctx.sim) throw new ToolError('disabled', 'The circuit debugger is not available here.')
  return ctx.sim
}

/** The scenario a `sim_run` names: a whole one, one of the blueprint's by id, or none. */
function runScenario(host: SimToolHost, args: Input<'sim_run'>): Scenario | undefined {
  if (args.scenario !== undefined && args.scenario_id !== undefined)
    throw new ToolError('invalid-input', 'Give scenario or scenario_id, not both.')
  if (args.scenario_id !== undefined) {
    const found = host.config().scenarios.find((s) => s.id === args.scenario_id)
    if (!found)
      throw new ToolError('invalid-input', `No scenario ${args.scenario_id} in this blueprint.`)
    return found
  }
  if (args.scenario === undefined) return undefined
  const parsed = parseScenario(args.scenario)
  if (!parsed.ok) throw new ToolError('invalid-input', parsed.message)
  return parsed.scenario
}

async function simRun(ctx: ToolContext, args: Input<'sim_run'>): Promise<unknown> {
  const host = simHost(ctx)
  const { blueprint } = blueprintOf(ctx)
  const scenario = runScenario(host, args)
  const result = await host.run(blueprint, {
    ticks: args.ticks,
    ...(scenario ? { scenario } : {}),
    watches: (args.watches ?? []).map((w) => ({ ...w, color: 0 })),
    breakpoints: args.breakpoints ?? [],
    overrides: args.overrides ?? []
  })
  return compact({
    final_tick: result.finalTick,
    watches: result.watches,
    hits: result.hits,
    train_events: result.trainEvents,
    not_simulated: result.notSimulated,
    unbound: result.unbound,
    truncated: result.truncated || undefined
  })
}

/** A tool result with an image (only `render_snapshot`). */
class Snapshot {
  constructor(
    readonly info: unknown,
    readonly image: ToolImage
  ) {}
}

async function renderSnapshot(ctx: ToolContext): Promise<Snapshot> {
  if (!ctx.snapshot) {
    throw new ToolError(
      'disabled',
      'Screenshots to the agent are turned off in the app (the user can allow them in the Agent tab). Use get_ascii_map instead.'
    )
  }
  const image = await ctx.snapshot()
  return new Snapshot(
    { note: 'The canvas as the user sees it now (view, zoom and overlays included).' },
    image
  )
}

function proposeImport(ctx: ToolContext, args: Input<'propose_import'>): Promise<unknown> {
  const host = proposalHost(ctx)
  const { blueprint } = blueprintOf(ctx)
  if ((args.blueprint === undefined) === (args.string === undefined))
    throw new ToolError('invalid-input', 'Give blueprint (JSON) or string, one of them.')
  try {
    const item = args.blueprint
      ? blueprintFromJson(args.blueprint, blueprint as JsonObject)
      : blueprintFromString(args.string!)
    return host.importBlueprint(item, args.summary)
  } catch (error) {
    if (error instanceof ImportRefused) throw new ToolError('invalid-input', error.message)
    throw error
  }
}

function proposalHost(ctx: ToolContext): ProposalHost {
  if (!ctx.proposals) throw new ToolError('disabled', 'Proposals are not available here.')
  return ctx.proposals
}

// ---------------------------------------------------------------------------

function plain(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? richTextToPlain(value) : undefined
}

function versionOf(payload: JsonObject): string | undefined {
  const version = payload['version']
  return typeof version === 'number' ? formatVersion(unpackVersion(version)) : undefined
}

function documentInfo(ctx: ToolContext): unknown {
  const root = rootNode(ctx.envelope)
  const entities = root.payload['entities']
  const count = Array.isArray(entities) ? entities.length : 0
  return compact({
    title: ctx.title,
    kind: rootKind(ctx.envelope),
    label: plain(root.payload['label']),
    description: plain(root.payload['description']),
    entity_count: root.kind === 'blueprint' ? count : undefined,
    variant_of: ctx.variantOf,
    excluded: ctx.excluded?.length
      ? ctx.excluded.map(({ entity }) => ({
          entity_number: entity['entity_number'],
          name: entity['name'],
          position: entity['position']
        }))
      : undefined,
    instance_count: ctx.instances?.length || undefined,
    game_version: versionOf(root.payload),
    game_data: ctx.db ? { version: ctx.db.gameVersion, mods: ctx.db.mods.map((m) => m.name) } : null
  })
}

interface Target {
  node: EnvelopeNode
  blueprint: Blueprint
  layout: BlueprintLayout
}

const layoutCache = new WeakMap<object, BlueprintLayout>()

function lookupOf(db: PrototypeDb | null): PrototypeLookup {
  return db ? dbPrototypeLookup(db) : fallbackPrototypeLookup
}

/** The document's blueprint with its layout; a planner is refused. */
const typeLookup =
  (ctx: ToolContext) =>
  (name: string): string | undefined =>
    lookupOf(ctx.db)(name)?.type ?? fallbackPrototypeLookup(name)?.type

function beltTool(run: () => unknown): unknown {
  try {
    return run()
  } catch (error) {
    if (error instanceof BeltToolRefused) throw new ToolError(error.code, error.message)
    throw error
  }
}

function blueprintOf(ctx: ToolContext): Target {
  const node = rootNode(ctx.envelope)
  if (node.kind !== 'blueprint') {
    throw new ToolError('not-a-blueprint', `The document is a ${node.kind}, not a blueprint.`)
  }
  const blueprint = node.payload as Blueprint
  let layout = layoutCache.get(node.payload)
  if (!layout) {
    layout = layoutBlueprint(blueprint, lookupOf(ctx.db))
    layoutCache.set(node.payload, layout)
  }
  return { node, blueprint, layout }
}

function counts(names: Iterable<string>): { name: string; count: number }[] {
  const map = new Map<string, number>()
  for (const name of names) map.set(name, (map.get(name) ?? 0) + 1)
  return [...map]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

async function blueprintSummary(ctx: ToolContext): Promise<unknown> {
  const { node, blueprint, layout } = blueprintOf(ctx)
  const analysis = await ctx.analyse(blueprint)
  const { bounds } = layout
  return compact({
    label: plain(node.payload['label']),
    entity_count: layout.entities.length,
    tile_count: layout.tiles.length,
    wire_count: layout.wires.length,
    bounding_box: bounds && {
      ...bounds,
      width: bounds.right - bounds.left,
      height: bounds.bottom - bounds.top
    },
    entities: counts(layout.entities.map((e) => e.entity.name)),
    tiles: counts(layout.tiles.map((t) => t.name)),
    unknown_prototypes: layout.unknownNames.length > 0 ? layout.unknownNames : undefined,
    warnings: { ...analysis.validation.counts, by_code: warningsByCode(analysis) },
    has_game_data: analysis.hasGameData
  })
}

function warningsByCode(analysis: AnalysisResult): Record<string, number> {
  const byCode: Record<string, number> = {}
  for (const w of analysis.validation.warnings) byCode[w.code] = (byCode[w.code] ?? 0) + w.count
  return byCode
}

function compactEntity(entity: BlueprintEntity): unknown {
  return compact({
    entity_number: entity.entity_number,
    name: entity.name,
    position: entity.position,
    direction: entity.direction,
    quality: entity['quality'],
    recipe: entity['recipe']
  })
}

function overlaps(
  box: { left: number; top: number; right: number; bottom: number },
  a: z.infer<typeof area>
): boolean {
  return box.left < a.right && box.right > a.left && box.top < a.bottom && box.bottom > a.top
}

async function warnedIndexes(
  ctx: ToolContext,
  blueprint: Blueprint,
  code: string | true
): Promise<Set<number>> {
  const analysis = await ctx.analyse(blueprint)
  const set = new Set<number>()
  for (const warning of analysis.validation.warnings) {
    if (code === true || warning.code === code) for (const i of warning.indexes) set.add(i)
  }
  return set
}

async function queryEntities(ctx: ToolContext, args: Input<'query_entities'>): Promise<unknown> {
  const { blueprint, layout } = blueprintOf(ctx)
  if (args.type && !ctx.db) {
    throw new ToolError(
      'no-game-data',
      'Filtering by type needs game data; filter by name instead.'
    )
  }
  const lookup = lookupOf(ctx.db)
  const warned =
    args.has_warning === undefined || args.has_warning === false
      ? undefined
      : await warnedIndexes(ctx, blueprint, args.has_warning)
  const matches = layout.entities.filter(
    (e) =>
      (args.name === undefined || e.entity.name === args.name) &&
      (args.type === undefined || lookup(e.entity.name)?.type === args.type) &&
      (args.recipe === undefined || e.entity['recipe'] === args.recipe) &&
      (args.area === undefined || overlaps(e.box, args.area)) &&
      (warned === undefined || warned.has(e.index))
  )
  const offset = args.offset ?? 0
  const limit = args.limit ?? 100
  const page = matches.slice(offset, offset + limit)
  const full = args.detail === 'full'
  return compact({
    total: matches.length,
    offset,
    entities: page.map((e) => (full ? e.entity : compactEntity(e.entity))),
    wires: full ? wiresAmong(blueprint, page) : undefined,
    instances: instancesAmong(
      page.map((e) => e.entity.entity_number),
      ctx.instances ?? []
    ),
    next_offset: offset + limit < matches.length ? offset + limit : undefined
  })
}

/** The blueprint's wires with both ends among `entities`, as in blueprint JSON. */
function wiresAmong(
  blueprint: Blueprint,
  entities: readonly { entity: BlueprintEntity }[]
): unknown[] {
  const numbers = new Set(entities.map((e) => e.entity.entity_number))
  const wires = blueprint['wires']
  if (!Array.isArray(wires)) return []
  return wires.filter(
    (w) => Array.isArray(w) && numbers.has(w[0] as number) && numbers.has(w[2] as number)
  )
}

/** Prototype facts without the sprite data. */
function entityFacts(db: PrototypeDb | null, name: string): unknown {
  if (db) {
    const proto = db.entities[name]
    if (!proto) return undefined
    return compact({
      type: proto.type,
      size: { width: proto.width, height: proto.height },
      display_name: db.names.entity?.[name],
      stats: proto.stats,
      rotatable: proto.rotatable,
      fast_replaceable_group: proto.fastReplaceableGroup
    })
  }
  const info = fallbackPrototypeLookup(name)
  return info && { type: info.type, size: { width: info.width, height: info.height } }
}

async function getEntity(ctx: ToolContext, args: Input<'get_entity'>): Promise<unknown> {
  const { blueprint, layout } = blueprintOf(ctx)
  const found = layout.entities.find((e) => e.entity.entity_number === args.entity_number)
  if (!found) {
    throw new ToolError(
      'stale-entity',
      `No entity with entity_number ${args.entity_number}. The user may have edited the blueprint; query again.`
    )
  }
  const analysis = await ctx.analyse(blueprint)
  const warnings = analysis.validation.warnings
    .filter((w) => w.indexes.includes(found.index))
    .map((w) => compact({ code: w.code, severity: w.severity, detail: w.detail }))
  const instance = memberIndex(ctx.instances ?? []).get(args.entity_number)
  return compact({
    entity: found.entity,
    instance: instance ? { id: instance.id, title: instance.title, locked: true } : undefined,
    footprint: found.box,
    prototype: entityFacts(ctx.db, found.entity.name),
    warnings
  })
}

async function getAnalysis(ctx: ToolContext, args: Input<'get_analysis'>): Promise<unknown> {
  const { blueprint } = blueprintOf(ctx)
  const analysis = await ctx.analyse(blueprint)
  const report = analysis[args.report]
  if (report === null) {
    throw new ToolError(
      'no-game-data',
      `The ${args.report} report needs game data, and none is loaded. The user can load it from the status bar.`
    )
  }
  const state = { truncated: false }
  return compact({
    report: args.report,
    data: trimLists(report, state),
    truncated: state.truncated || undefined
  })
}

/** Cuts every list longer than `MAX_REPORT_LIST`, recursively. */
export function trimLists(value: unknown, state: { truncated: boolean }): unknown {
  if (Array.isArray(value)) {
    if (value.length > MAX_REPORT_LIST) state.truncated = true
    return value.slice(0, MAX_REPORT_LIST).map((v) => trimLists(v, state))
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trimLists(v, state)]))
  }
  return value
}

/** Characters for entity names in `get_ascii_map`, most frequent name first. */
const MAP_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789@$%&*+=?'
const MAP_EMPTY = '.'
const MAP_TILE = ','
const MAP_OVERFLOW = '#'

function asciiMap(ctx: ToolContext, args: Input<'get_ascii_map'>): unknown {
  const { layout } = blueprintOf(ctx)
  const bounds = args.area ?? layout.bounds
  if (!bounds) return { width: 0, height: 0, rows: [], legend: {} }
  const left = Math.floor(bounds.left)
  const top = Math.floor(bounds.top)
  const width = Math.ceil(bounds.right) - left
  const height = Math.ceil(bounds.bottom) - top
  if (width <= 0 || height <= 0) throw new ToolError('invalid-input', 'The area is empty')
  if (width > MAX_MAP_SIDE || height > MAX_MAP_SIDE) {
    throw new ToolError(
      'too-large',
      `The area is ${width}×${height} tiles; at most ${MAX_MAP_SIDE}×${MAX_MAP_SIDE}. Pass a smaller area (the bounding box is in get_blueprint_summary).`
    )
  }
  const grid = Array.from({ length: height }, () => new Array<string>(width).fill(MAP_EMPTY))
  const set = (x: number, y: number, char: string): void => {
    const row = grid[y - top]
    if (row && x >= left && x < left + width) row[x - left] = char
  }
  for (const tile of layout.tiles) set(tile.x, tile.y, MAP_TILE)

  const inArea = layout.entities.filter((e) =>
    overlaps(e.box, { left, top, right: left + width, bottom: top + height })
  )
  const legend: Record<string, string> = {}
  const charOf = new Map<string, string>()
  counts(inArea.map((e) => e.entity.name)).forEach(({ name }, i) => {
    const char = MAP_CHARS[i] ?? MAP_OVERFLOW
    charOf.set(name, char)
    if (char !== MAP_OVERFLOW) legend[char] = name
  })
  for (const e of inArea) {
    const char = charOf.get(e.entity.name) ?? MAP_OVERFLOW
    for (let y = Math.floor(e.box.top); y < Math.ceil(e.box.bottom); y++) {
      for (let x = Math.floor(e.box.left); x < Math.ceil(e.box.right); x++) set(x, y, char)
    }
  }
  const showLegend = args.legend ?? true
  return compact({
    origin: { x: left, y: top },
    width,
    height,
    rows: grid.map((row) => row.join('')),
    legend: showLegend
      ? {
          ...legend,
          [MAP_EMPTY]: 'empty',
          [MAP_TILE]: 'tile only',
          ...(charOf.size > MAP_CHARS.length ? { [MAP_OVERFLOW]: 'other entities' } : {})
        }
      : undefined
  })
}

function lookupPrototype(ctx: ToolContext, args: Input<'lookup_prototype'>): unknown {
  const { name } = args
  const db = ctx.db
  const entity = entityFacts(db, name)
  const item = db?.items[name]
  const recipe = db?.recipes[name]
  if (!entity && !item && !recipe) {
    throw new ToolError(
      'unknown-prototype',
      db
        ? `No entity, item or recipe named ${name} in the loaded game data.`
        : `No game data is loaded, and ${name} is not a known entity.`
    )
  }
  return compact({
    name,
    entity,
    item: item && { ...item, display_name: db?.names.item?.[name] },
    recipe: recipe && { ...recipe, display_name: db?.names.recipe?.[name] },
    has_game_data: db !== null
  })
}

function getSelection(ctx: ToolContext): unknown {
  const node = rootNode(ctx.envelope)
  const entities = node.kind === 'blueprint' ? node.payload['entities'] : undefined
  const list = Array.isArray(entities) ? entities : []
  const numbers = ctx.selection.flatMap((i) => {
    const entity = list[i]
    return isJsonObject(entity) && typeof entity['entity_number'] === 'number'
      ? [entity['entity_number']]
      : []
  })
  return { entity_numbers: numbers }
}

/** Drops `undefined` fields so results stay small. */
function compact<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>
}
