import type { RootKind } from '../codec'

/**
 * The context block placed before each user prompt, and the session instructions
 * (docs/spec/07-agent-acp.md § Context sent with each prompt).
 */

export interface PromptContext {
  /** Document title (plain text). */
  title: string
  kind: RootKind
  /** Entities of the open blueprint, when the open item is one. */
  entityCount?: number
  /** Game version the blueprint was saved with. */
  gameVersion?: string
  /** Loaded mods (without `base`), when game data is loaded. */
  mods?: string[]
  /** Names of the selected entities (one per entity). */
  selection: string[]
  /** Validation warnings by code, when the analysis of the open blueprint is current. */
  warnings?: Record<string, number>
  /** Extra lines: the open proposal, what the user did with the last one. */
  notes?: string[]
}

const KIND_NAMES: Record<RootKind, string> = {
  blueprint: 'blueprint',
  blueprint_book: 'blueprint book',
  deconstruction_planner: 'deconstruction planner',
  upgrade_planner: 'upgrade planner'
}

/** How many names `nameCounts` lists before "…". */
const MAX_LISTED = 5

/** "a ×3, b ×1", most frequent first. */
export function nameCounts(names: readonly string[], max = MAX_LISTED): string {
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  const sorted = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const shown = sorted.slice(0, max).map(([name, n]) => `${name} ×${n}`)
  if (sorted.length > max) shown.push('…')
  return shown.join(', ')
}

const entities = (n: number): string => `${n} ${n === 1 ? 'entity' : 'entities'}`

function modsFact(mods: string[] | undefined): string {
  if (!mods) return 'no game data loaded'
  return mods.length > 0 ? `mods: ${mods.join(', ')}` : 'no mods'
}

function warningsLine(warnings: Record<string, number>): string {
  const entries = Object.entries(warnings)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const total = entries.reduce((n, [, count]) => n + count, 0)
  if (total === 0) return 'Warnings: none'
  const counts = entries.map(([code, n]) => `${n} ${code}`).join(', ')
  return `Warnings: ${total} (${counts})`
}

export function contextBlock(ctx: PromptContext): string {
  const facts = [KIND_NAMES[ctx.kind]]
  if (ctx.entityCount !== undefined) facts.push(entities(ctx.entityCount))
  if (ctx.gameVersion) facts.push(`game ${ctx.gameVersion}`)
  facts.push(modsFact(ctx.mods))
  const lines = [
    `Document: ${JSON.stringify(ctx.title)} (${facts.join(', ')})`,
    ctx.selection.length > 0
      ? `Selection: ${entities(ctx.selection.length)} (${nameCounts(ctx.selection)})`
      : 'Selection: none'
  ]
  if (ctx.warnings) lines.push(warningsLine(ctx.warnings))
  lines.push(
    ...(ctx.notes ?? []),
    'Use the factorio-blueprint tools to inspect and edit. Do not guess entity data.'
  )
  return lines.join('\n')
}

/**
 * The agent's instructions and the Factorio basics for tool use, sent once per
 * session: as the session's system prompt when the agent takes one (replacing
 * its own instructions where it can), else before the first prompt.
 */
export const AGENT_INSTRUCTIONS = [
  'You are helping the user with a Factorio blueprint in a desktop blueprint editor.',
  'Your tools are the factorio-blueprint MCP tools, plus web search when the user allows it. You have no shell, files or code execution, and you cannot encode or decode blueprint strings: read and edit the blueprint through the tools. Pass a blueprint string to propose_import only when the user gave you one.',
  'Read the blueprint only through the tools; never guess entity data.',
  'Answer in short markdown. Prefer a few well-aimed tool calls over many small ones: get_ascii_map for the layout, query_entities with an area and detail "full" for the entity data, rather than get_entity one by one.',
  'For small changes use propose_edits; for a redesign of the whole blueprint, propose_import with plain blueprint JSON.',
  'If a request needs a long design search, say so and propose a plan or ask the user instead of working on it at length.',
  'Coordinates are in tiles. An entity position is its centre: a 1×1 entity sits at x.5, y.5; a 3×3 at x.5 too; a 2×2 at whole numbers.',
  'x grows to the east (right), y grows to the south (down).',
  'Directions have 16 steps: 0 north, 4 east, 8 south, 12 west.',
  'entity_number identifies an entity in tool calls. If a tool says an entity is stale, query again: the user may have edited the blueprint.',
  'Rates in analysis reports are per second.',
  'You cannot change the blueprint directly. Edits are proposals that the user reviews and accepts in the app.'
].join('\n')

/** The text the user's message becomes: the context block, then the user's text. */
export function buildPrompt(text: string, ctx: PromptContext): string {
  return `${contextBlock(ctx)}\n\n${text}`
}

/** The first prompt of a session whose agent took no system prompt: the instructions go first. */
export function withInstructions(prompt: string, instructions = AGENT_INSTRUCTIONS): string {
  return `${instructions}\n\n${prompt}`
}
