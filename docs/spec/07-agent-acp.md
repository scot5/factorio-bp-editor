# 07 — Agent integration (ACP)

The agent is **optional**. The app is fully usable without it, and no agent process starts until the user opens the agent panel.

## Protocol overview

The [Agent Client Protocol](https://agentclientprotocol.com) (ACP) is JSON-RPC 2.0 over stdio between a **client** (an editor, here our app) and an **agent** (here Claude). The app is the ACP client:

```
Renderer (chat UI) ⇄ IPC ⇄ Main: AgentService (ACP client) ⇄ stdio ⇄ Claude Code ACP adapter ⇄ Claude
                                     │
                                     └── also starts BlueprintToolServer (MCP) and passes it to the agent in session/new
```

- The agent is the **Claude Code ACP adapter**, npm package `@agentclientprotocol/claude-agent-acp` (0.113 when M6 started; it replaced the deprecated `@zed-industries/claude-code-acp`). The client side uses `@agentclientprotocol/sdk` (2.x, replacing `@zed-industries/agent-client-protocol`). Both are regular dependencies, shipped with the app. The adapter's `bin` script runs as a child process using Electron's bundled Node (`ELECTRON_RUN_AS_NODE=1`). End users do not need Node or a package manager installed. The adapter pulls in `@anthropic-ai/claude-agent-sdk`, whose Claude Code binary is a per-platform optional dependency. No process can run a file inside `app.asar`, so `electron-builder.yml` unpacks `@anthropic-ai/claude-agent-sdk-*`, and in a packaged app the main process passes the unpacked binary to the adapter in `CLAUDE_CODE_EXECUTABLE`. With that variable set, the adapter passes MCP servers and settings to Claude Code as command-line flags.
- The agent command and arguments can be set in settings (`settings.json` → `agent: { command, args }`; a malformed value falls back to the default), so any ACP-compatible agent can be used. Claude is the default and the one that is tested.

### Lifecycle

1. `initialize`: the client advertises its capabilities. **fs**: read and write text files limited to a per-session scratch dir only (see Permissions). **terminal**: not advertised.
2. `session/new` with `cwd` = a per-session scratch directory, `mcpServers` = `[BlueprintToolServer]`, the Claude Code options of § Session setup in `_meta` and, when the agent advertises `sessionCapabilities.systemPrompt`, the instructions as `systemPrompt` (see § Session setup).
3. `session/set_config_option` for the user's model and reasoning choice, when the session reports those options (see § Model and reasoning).
4. `session/prompt` with the user message plus a **context block** (see below).
5. Stream `session/update` notifications into the chat UI: agent message chunks, thoughts (collapsible), tool calls with their status, and plans. `config_option_update` replaces the session's options.
6. `session/request_permission` → a modal or inline prompt in the chat → the user's answer goes back.
7. `session/cancel` when the user presses Stop.
8. `session/close` (when the agent advertises `sessionCapabilities.close`) when the user starts a new chat (see § New chat and history).

Sessions are per document. Switching document tabs switches the active session. Sessions do not persist across restarts in v1.

The process starts on the first `start` or `prompt` call, not at app start. One process serves every session. Each `session/new` gets a fresh scratch directory under `<userData>/agent-scratch/`; the whole folder is removed when the agent stops and before it starts again (stale folders after a crash). The app stops the agent when it quits. If the process exits, the status becomes `error` with the exit code and the last 4 KB of stderr, every session and pending permission request is dropped, and the next `start` or `prompt` spawns a new process.

### Session setup

The agent is a blueprint assistant, not a coding agent. Left to its defaults, Claude Code brings its shell, file and subagent tools, its long coding instructions and the user's own Claude Code setup (CLAUDE.md, memory, plugins, skills, other MCP servers). In practice the model then exported the blueprint string and decoded it with scripts, and spent most of a turn's tokens on context unrelated to the blueprint (user report, 2026-12-17). So every `session/new` narrows it down:

- **Instructions:** `systemPrompt` in `override` mode when the agent advertises `sessionCapabilities.systemPrompt.mode.override` (the Claude adapter does), so they replace the agent's own instructions; `append` mode when it supports only that; before the first prompt otherwise. Since they are the whole system prompt, they are self-contained (`AGENT_INSTRUCTIONS` in `src/core/agent/context.ts`), in short sections:
  - **Tools:** the blueprint tools (and web search, when allowed) are the only tools; the agent cannot encode or decode blueprint strings (`propose_import` takes one only when the user gave it); prototype facts come from `lookup_prototype`; edits are proposals.
  - **Workflow:** orient (`get_blueprint_summary`, `get_ascii_map`), read the area with `query_entities` `detail: "full"`, propose once (`propose_edits`, or `propose_import` with JSON for a redesign), check it (the read tools with `draft: true`), fix refused ops and new warnings with one follow-up (`propose_edits` after an edits proposal, which adds to it; a corrected whole blueprint with `propose_import` after an import, since `propose_edits` replaces an import proposal with edits to the current document), then stop with a short summary. Answer briefly; propose a plan or ask instead of a long design search.
  - **Coordinates:** tiles, entity centres, axes, 16-way directions, `entity_number` and stale entities, rates per second.
  - **Guides:** one line per topic guide (§ Guides), with the rule to read a topic's guide with `get_guide` before working on it, and one line on belt direction. The belt rules (lanes, side-loading, underground pairs, splitters, balancers) moved from here into the `belts` guide, so a session that never touches belts does not pay for them.
- **Claude Code options** (`_meta.claudeCode.options`, `claudeSessionMeta` in `src/core/agent/types.ts`; other ACP agents ignore them): `tools: []`, so no built-in tool (no shell, file, subagent or tool-search tool), or `['WebSearch', 'WebFetch']` when the user allows web search; `allowedTools: ['mcp__factorio-blueprint__*']`, so the blueprint tools run without a permission prompt whatever the user's own rules; `settingSources: []`, so none of the user's Claude Code settings, CLAUDE.md, memory or plugins load (the CLI login is not a setting and still works; auth configured in the user's `settings.json`, such as `apiKeyHelper`, does not apply here); `strictMcpConfig: true`, so the blueprint server is the only MCP server.
- **No plan mode:** the adapter still reads the user's `permissions.defaultMode` on its own (adapter 0.113; a client cannot override it in `session/new`). A session that starts in `plan` mode, which would block the proposal tools, is set to `default` with `session/set_config_option` right after `session/new`, before the model and reasoning choices (`leavePlanMode` in `src/core/agent/session-config.ts`).
- **Tools always loaded:** each blueprint tool carries `_meta: { "anthropic/alwaysLoad": true }`, so Claude Code puts them in the prompt instead of deferring them behind its tool search.

### Model and reasoning

The user picks the model and the reasoning level in the agent settings (⚙). Both are ACP session config options, not agent-specific `_meta`: the agent reports them in the `session/new` response (`configOptions`), and the app sets them with `session/set_config_option`. The app finds them by category (`model`, `thought_level`), else by the Claude Code ids (`model`, `effort`), and handles only `select` options (groups flattened).

- **Stored** in `settings.json` → `agent.model` / `agent.effort`: a value id string (at most 200 characters) or `null` for "Agent default" (send nothing). Default `null`.
- **Applied** right after `session/new`: first the model, then the effort from the options the model change returned (effort levels depend on the model). A value is sent only when the option exists, lists that value and has another current value. When the agent refuses, the session keeps its own value; the panel always shows what the agent reports.
- **Changing** either setting applies it to every open session at once (`session/set_config_option`), and to new ones.
- **Offered values** are the ones the agent reported for this document's session, else the last list any session reported, else the fallback: the Claude Code family aliases `haiku`, `sonnet`, `opus` and the levels `low`, `medium`, `high`. A saved value the list lacks is still shown. When a session reported options but not this one, the picker is disabled.
- The Claude adapter (0.113) reports `model` (values such as `default`, `opus`, `sonnet`, `fable`, `haiku` and full model ids, with display names like "Opus 5.5") and `effort` (`default`, `low` … `max`), plus `mode` and `fast`, which the app leaves alone. It accepts the aliases.

### New chat and history

**New chat** (Agent tab, above the transcript) starts over with a fresh session; the agent forgets the conversation. Main cancels the document's running turn, answers its pending permission requests `cancelled`, revokes the session's MCP token, sends `session/close` when supported, and removes the scratch directory if it can (on Windows the agent may still hold it as its working directory; the whole folder goes on the next stop or start). The old session's late `turn-end` is not reported. The next prompt creates a new session, which gets the instructions and the model and reasoning choice again.

The renderer moves the old transcript into the document's **history** (newest first; in memory only, like transcripts, except for documents in the library, whose chats persist and resume: [08](08-library.md#agent-chat)) and shows an empty chat. **History (n)** lists the earlier chats with their first message, the time New chat was pressed and the message count; one opens read-only (permission cards closed), with **All chats** to go back and **Back to chat** to return. Sending a message returns to the current chat. An open proposal stays: it belongs to the document, not to the chat. Earlier chats cannot be continued.

## Authentication

The Claude Code ACP adapter uses the user's existing Claude Code login (subscription or API key in its own config). The app does **not** handle or store Claude credentials. If the adapter reports that it is not logged in, the panel shows instructions and a "Retry" button (as built: an ACP `auth_required` error from `session/new`; the hint says to run `claude` in a terminal and log in; Retry restarts the agent). There is no API-key field (user decision, 2026-11-29): the CLI login is the only way in.

## Blueprint tools (MCP)

The agent works on blueprints **only through tools**. It never receives the blueprint string: there is no tool that hands it out (an `export_string` tool was removed because the model decoded the string with scripts instead of using the tools; § Session setup). The `BlueprintToolServer` is an MCP server run by the main process. Each call is forwarded to the renderer, which runs it against the live document store.

- **Transport:** local streamable HTTP on `127.0.0.1` (random port, stateless, JSON responses), named `factorio-blueprint`, so the model sees `mcp__factorio-blueprint__<tool>`. A stdio sub-server was rejected: it would need its own process and a channel back into main. The server is passed in `session/new` only when the agent's `initialize` reports `mcpCapabilities.http`.
- **Auth:** each `session/new` gets its own random 256-bit bearer token, sent as an `Authorization` header in the `McpServer` entry. The token says which document the session belongs to. Requests with another `Host` than `127.0.0.1:<port>` (DNS rebinding), another path than `/mcp`, a missing or unknown token, or a body over 1 MB are refused. All tokens are revoked when the agent stops or exits.
- **Forwarding:** main sends `{ callId, docId, tool, args }` to the window (`agent:tool-call`); the renderer's tool host answers with `agent:tool-result`. A call fails with `no-document` when no window is open or the document was closed, and with `timeout` after 30 s.
- **Implementation:** the tools are pure functions in `src/core/agent/tools.ts` with zod inputs; the MCP tool list's JSON Schemas are generated from them, and input is validated in `runTool`. `get_analysis`, `get_blueprint_summary`, `get_entity` and `has_warning` queries use the Analysis panel's result when it is for the same blueprint and game data, else one analysis run in the worker (cached per blueprint object).
- **Results:** success is the data as compact JSON text (snake_case keys). Failure is an MCP `isError` result with the text `<code>: <message>`. Codes: `invalid-input`, `unknown-tool`, `no-document`, `not-a-blueprint`, `stale-entity`, `unknown-prototype`, `no-game-data`, `too-large`, `disabled`, `timeout`, `internal`. Messages say what to do next (query again, pass a smaller area, load game data).
- **One item:** a document is one blueprint or planner (08 § Folders and books), so the tools take no book path and their results carry none; blueprint tools refuse a planner with `not-a-blueprint`. An old client's `path` argument is ignored (unknown keys are dropped). Labels and descriptions are sent as plain text (rich text tags reduced by the parser).

### Read tools (no approval needed)

| Tool | Returns |
| --- | --- |
| `get_document_info` | Kind (blueprint or a planner), label, description, entity count (blueprints), game version, mods; `variant_of` (the base's title) for a variant document, `instance_count` when the blueprint has sub-blueprint instances |
| `get_blueprint_summary` | Bounding box, entity counts, tiles, wire counts, warnings count |
| `query_entities(filter, detail?)` | Entities matching name, type, area, recipe or has-warning. Paged. `detail: "compact"` (default): number, name, position, direction, quality, recipe. `detail: "full"`: each entity's whole blueprint JSON, plus `wires`, the blueprint's wires with both ends on the page, so one call reads a layout (underground `type`, splitter priorities, filters, control behaviour). Either way, `instances` lists the sub-blueprint instances among the page's entities (`id`, `title`, their `entities`), so the agent leaves locked members out of its ops. |
| `get_entity(entity_number)` | Full entity JSON plus resolved prototype facts (size, speed, …), and `instance: { id, title, locked: true }` for a member of a sub-blueprint instance |
| `get_analysis(report)` | Any report from [06](06-analysis.md): `inventory`, `production`, `logistics`, `power`, `circuits`, `validation` |
| `get_ascii_map(area?, legend?)` | A text grid of the area (one char per tile, with legend), so the model can reason about layout cheaply |
| `lookup_prototype(name)` | Prototype facts from the PrototypeDb (recipes, speeds, sizes) |
| `list_instances(id?)` | The blueprint's sub-blueprint instances (11): `id`, `title`, `source` (library entry id), `placement`, `box` (members' footprints and tile cells), `entity_count`, `tile_count`, `own_parameters`. With `id`, only that instance, plus `entity_numbers` of its members; an unknown id is `invalid-input` |
| `get_parameters` | The blueprint's parameter entries in order (10 § Background): `index`, `type`, `id`, `name`, `number`, `formula`, `variable`, `dependent`, `asked`, `depends_on`, and where each is used: `used_by` (entity_numbers whose settings hold the placeholder, in a value or in rich text, or the number as an amount, as the game matches it), `in_schedules`, `in_icons` |
| `trace_belt(entity_number, upstream?)` | A belt line from a belt, underground belt or splitter (06 § 8): steps with `entity_number`, `name`, `position`, `kind`, `direction`, `side_loaded_by` (`entity_number`, `lane`) and `joined_by`, and `end`: `end` (`blocked`), `splitter` (`branches`, the entity each half feeds or null), `loop` (`to`), `start`, `merge` (`fed_by`), `limit`. Another entity is `invalid-input` |
| `explain_network(entity_number)` | The red and green networks the entity is on, from the circuits report (06) of the analysis worker, as `get_analysis` uses it, in `circuit-tools.ts`: `entity` (its settings as rich-text lines) and per network `color`, `id` (as in `get_analysis circuits`), `side` (for a combinator: `input`, `output` or both; a constant combinator's wires are `output`), `member_count`, `members` (entity_number, name, position, `sides` for combinators, `sends` signal tags, `reads`, `settings`; at most 100, then `truncated`) and `signals` (tag or reading, constant `count`, `from` entity_numbers). Off the wires: no networks and a `note`. Unknown entity is `stale-entity` |
| `check_balancer(area?, entity_numbers?)` | The splitter network there (06 § 8): `inputs` and `outputs` (`id` I1…/O1…, entity, `half_front` for a splitter half), `shares`, `lost` (only when not all zero), `all_reach_all`, `balanced`, `throughput_unlimited` (`ok`, `checked`, `failures` with input and output ids and `max_flow`, `stopped`) and `notes`. Both filters: entities in both; neither: the whole blueprint. No belts there is `invalid-input` |
| `find_balancer(inputs, outputs, origin, direction?, tu?, max_width?, max_length?, belt?)` | A balancer template that fits (06 § 9), placed with its bounding box's top-left on `origin` and items flowing in `direction`: `found`, `template` (`id`, `inputs`, `outputs`, `tu`, `width`, `length`), `belts` (the tier's names), `area`, `inputs` and `outputs` (`id`, `name`, `position`, `direction`, `half_front`), `check` (`balanced`, `all_reach_all`, `throughput_unlimited`, with `throughput_checked: 'partial'` and `throughput_stopped` as in `check_balancer` when that check did not cover every combination, and `notes`; a tier name the game data does not know is checked as the base game's belt, underground or splitter), `ops` (`place` ops for `propose_edits`) and `next`. Nothing fits: `found: false`, `message`, `available` (every template's size). A belt that is not a transport belt is `invalid-input` |
| `get_guide(topic)` | The topic guide: `{ topic, title, guide }`, markdown (§ Guides). Works for any document, planners included |
| `get_selection` | Entity numbers the user has selected right now |
| `render_snapshot` | PNG of the canvas, when the document is the one on screen. **Only if the user enabled "Allow screenshots to the agent".** Until that setting exists (M6 step 5) it always fails with `disabled`. |

**Draft reads:** `get_blueprint_summary`, `query_entities`, `get_entity`, `get_analysis`, `get_ascii_map`, `trace_belt`, `explain_network`, `check_balancer` and `sim_run` take `draft: true`, which runs them on the open proposal's draft (the document plus the proposal, as the card shows it; `ProposalHost.draft()`, `draftOf` in `store/proposals.ts`) instead of the document, with no selection. Sub-blueprint membership (`locked`, `instances`) follows the draft: an edits draft keeps the document's instances, an import draft has none (Accept relinks what it can, 11 § Replacing the parent). Without an open proposal that is `invalid-input`. So the agent can check what it proposed (a balancer, a belt line) before the user reviews it; entity_numbers of placed entities are the `created` ones of the proposal result.

Limits: `query_entities` pages hold at most 500 entities (default 100; `next_offset` when more match). `get_analysis` cuts every list over 200 entries and sets `truncated`. `get_ascii_map` covers at most 150 × 150 tiles (`too-large` otherwise); characters are `A`–`Z`, `a`–`z`, digits and a few symbols per entity name, most frequent first, `#` for names beyond those, `.` empty and `,` tile only; rows run top to bottom from `origin`. `query_entities` with `type` needs game data.

**Not yet:** `generate_balancer` (#200), a SAT-laid-out balancer to order with the same result as `find_balancer` (06 § 9).

The circuit debugger adds `sim_get_config`, `sim_run` and `sim_get_session` ([09](09-circuit-debugger.md#agent-access)); they fail with `disabled` where the debugger is not available, and `sim_run` with `timeout` after 25 s.

### Guides

Knowledge the agent needs only for some tasks (how belts, sub-blueprints, variants and parameters work, and later balancers, trains, circuits and production) is kept out of the system prompt in **topic guides**, which the agent reads with `get_guide(topic)`. The system prompt lists each topic with a one-line summary. This is the progressive disclosure of Claude Code skills, built as an MCP tool instead (user decision, 2026-12-17): it works with any ACP agent, needs no files on disk and no Skill tool (§ Session setup keeps the built-in tools off), and can be tested in Vitest. No subagents either (same decision): each one starts without the session's context and reads the blueprint again, and checking tools do a reviewer's work at no model cost.

- The guides are string modules in `src/core/agent/guides.ts` (`GUIDES`: `title`, `summary` for the index, `body` in markdown), so core stays pure and every process can import them. The topic is a zod enum of their keys, so an unknown topic is `invalid-input`.
- A guide holds no game numbers (03): it says where a fact comes from (`lookup_prototype`, an analysis report). Tests check this, a size cap of 6 KB per guide, that every tool a guide names exists, and that every topic it names exists.
- Topics: `belts` (lanes, corners and side-loading, underground pairs and weaving, splitter settings, `trace_belt`, checking a proposal with its result and with `draft: true` reads), `balancers` (balanced and throughput-unlimited, starting from a `find_balancer` template, building blocks, the rule to run `check_balancer` before and after each change and to report its result, and when to stop and ask), `circuits` (wires and connector ids, the combinator rules of 09 § Combinators, patterns: clock, change pulse, two-threshold latch, memory, passing one signal; reading a circuit with `explain_network`, checking it with `sim_run`), `trains` (stops and signals, stackers, loading and unloading layouts, even loading across wagons, train limits from circuits, and that schedules are not readable yet and `propose_import` drops them), `sub-blueprints` (11: locked members, what may change around them, when to send the user to the source, shared placeholders), `variants` (10: what a variant changes, how values resolve, why the agent cannot change one), `parameters` (10 § Background: id and number parameters, placeholders, formulas, dependencies).

### Write tools (create proposals)

Write tools **never change the document directly**. They append to a **proposal**, a list of edit commands from [05](05-editing.md) applied to a draft copy:

| Tool | Effect |
| --- | --- |
| `propose_edits(commands[], summary)` | Validate and apply the commands to the draft. Returns the resulting diff summary and any new warnings. |
| `propose_import(blueprint \| string, summary)` | Replace the draft with a whole new blueprint (for redesigns): plain blueprint JSON, or a blueprint string the user gave |
| `discard_proposal` | |
| `propose_scenario`, `propose_breakpoints` | Circuit debugger config proposals ([09](09-circuit-debugger.md#agent-access)): a card of their own below the proposal card; Accept changes the debug config, not the document |

The command schema is the same JSON used internally (`{ op: 'place', name, position, direction, … }`), described in the tool's input schema so the model can produce it directly.

As built (M6 step 4, `src/core/agent/ops.ts`):

- **Ops** (zod `AGENT_OP`, one per M5 command, entities named by `entity_number`): `place { name, position, direction?, quality?, recipe?, properties? }` (`properties`: other top-level entity keys set after placing, such as an underground belt's `type` or a splitter's `input_priority`; `entity_number`, `name`, `position`, `direction`, `orientation`, `quality` and `recipe` there refuse the op), `delete`, `move { dx, dy }`, `rotate { turn: cw | ccw }`, `mirror { axis }`, `set_recipe { recipe | null, quality? }`, `set_quality`, `set_modules { modules: ({ name, quality? } | null)[] }`, `set_property { key, value | null }` (null removes the key; `entity_number`, `name` and `position` stay refused, as in the inspector), `set_tiles { area | cells, name | null }` (05 § Tiles: `area` is `{ left, top, right, bottom }` in whole tiles, right and bottom exclusive, `cells` lists top-left corners; exactly one of them; `null` removes the tiles there; at most 100,000 cells; with game data an unknown tile is refused ("Unknown tile lava."); cells of a sub-blueprint are refused by the lock, as for the tile brush), `connect_wire` / `disconnect_wire { from, to: { entity, connector } }`, and two bulk ops for layout work: `place_line { name, from, to, direction?, quality?, properties? }` (one `place` per footprint along a row or column (the footprint as placed: turned with the direction only when the prototype can rotate), from `from` to `to` inclusive, facing the way the line runs unless `direction` is given; a diagonal is refused; at most 1,000 entities) and `copy { entities, dx, dy, count? }` (the entities with the wires, schedules and stock connections among them, pasted `count` times (default 1, at most 100), each `dx, dy` further, with the paste command of 05 § Copy and paste, so they replace what they land on and keep sub-blueprint members; `dx = dy = 0` is refused). An unknown `entity_number` refuses the op with "query again".
- **Draft:** a proposal stores ops, not a copy. The draft is always *the document as it is now* plus the ops, applied one by one; a refused op is skipped and reported, the rest still apply. So the user can keep editing while a proposal is open, and an op that no longer fits shows as refused. A proposal belongs to the document's blueprint; `propose_edits` appends ops and summaries to an open edits proposal, and replaces a `propose_import` one.
- **Tool result** of `propose_edits` / `propose_import`: `{ proposal: { kind, ops }, results?: [{ op, ok, error?, warnings?, created? }], diff: { added, removed, changed, wires_added, wires_removed, tiles_changed }, warnings_before, warnings_after, note }`. `results` comes only from `propose_edits` (an import has no ops). `created` is the new `entity_number` of a `place`, so later ops can name it; `created_entities` lists those of a `place_line` or `copy` (the numbers above the blueprint's highest before the op, in order), which the card highlights. Warnings are validation counts by code, from the analysis worker. `propose_import` replaces the document's blueprint; it takes exactly one of `blueprint` or `string`. `string` is a blueprint string (not a book or planner), meant for one the user gave: the instructions tell the agent it cannot encode one. `blueprint` is plain blueprint JSON (`IMPORT_BLUEPRINT`, `src/core/agent/import.ts`): `entities` (each with `name` and `position`, any other keys kept), optional `tiles`, `wires` and other blueprint keys. `entity_number`s are given on every entity (unique) or on none (then numbered 1… in order); wires must name existing ones. A given `version` must be a whole number (the packed version, 02); the current blueprint's own keys (label, description, icons, version, …) are kept unless given, except its layout (`entities`, `tiles`, `wires`, `schedules`, `stock_connections`); `item` is always `blueprint`. Refusals are `invalid-input`. The JSON form exists so a redesign never needs an encoded string (§ Session setup). `discard_proposal` answers `{ discarded }`.
- **Accept** runs `applyAgentOps` (all accepted ops in one command, so one undo step named "Agent: N edits") or `replaceItem` ("Agent: replace blueprint") through the document store, like any edit. Accept selected applies only the ticked ops that still apply. The document must be the active one; the Agent tab always shows the active document's chat and proposal, so the card never offers Accept for another document (the check only guards stale calls).

### Proposal review

When a proposal exists, the UI shows:

- A diff overlay on the canvas (added, removed, changed) and a diff list, with production and power deltas from [06](06-analysis.md#7-diff).
- The agent's summary.
- **Accept** (applies all commands as one undoable step), **Reject**, or **Accept selected** (pick individual commands).

The agent learns the outcome from the next tool result or prompt context ("user accepted 5/7 edits").

As built: while a proposal is open, the context block says so ("Proposal: 7 edits are waiting for the user to review (nothing applied yet)."). After Accept or Reject, the next prompt's context block carries one line with the outcome ("The user accepted 1 of 3 proposed edits. The proposal is closed." or "The user rejected the proposal (…). Nothing was applied."), once.

**Review UI:** the proposal card sits in the Agent tab between the transcript and the input: the diff counts, the summary (markdown), each op with a checkbox, its refusal reason or warnings, the power, production and bill-of-materials deltas, and **Accept**, **Accept selected (n)** (when some op is unticked) and **Reject**. **Show on canvas** (on by default) draws the draft instead of the document while the proposal's blueprint is the one shown, with the diff overlay (green added, yellow changed, red outlines where entities were removed) and a banner. The canvas is read-only while it previews: no selection, no place, wire or paste tool. Pointing at an op in the card (or focusing its checkbox) highlights its entities in the preview with the selection outline: the entity a `place` created, both ends of a wire, the listed entities otherwise (`opEntities`); a delete or a refused op highlights nothing, since the removed outlines already show deletions. The counts and the overlay come from `proposalDiff` (`src/core/agent/proposal.ts`, built on `diffBlueprints`, no analysis, so they show at once). The deltas come from the analysis worker's `compare(document blueprint, draft)` with the Analysis tab's settings, as in the Compare section (06 § 7): power (peak, drain, generation) and production only with game data, the bill of materials always. They appear when the worker answers and follow the draft (all ops, ticked or not, like the overlay) as the proposal grows or the document changes. The tool result does not carry them.

## Context sent with each prompt

A small, automatically built block placed before the user's text:

```
Document: "Green circuits 1.2/s" (blueprint, 342 entities, game 2.1.25, mods: space-age, quality, elevated-rails)
Selection: 12 entities (assembling-machine-2 ×12)
Warnings: 3 (2 unpowered, 1 invalid-module)
Sub-blueprints: 2 instances ("Iron unloader" ×2); their entities are locked (get_guide sub-blueprints).
Parameters: 3 (2 id, 1 number) (get_guide parameters).
Use the factorio-blueprint tools to inspect and edit. Do not guess entity data.
```

A short system-style instruction describes Factorio basics that matter for tool use: tile coordinates, entity centres, 16-way directions, and that edits are proposals. It is the session's `systemPrompt` when the agent supports it, which the Claude adapter does (§ Session setup).

How the block is built (`src/core/agent/context.ts`, filled from the stores by `src/renderer/store/agent.ts`):

- The title is the document title, JSON-quoted. The facts are the root kind, the open blueprint's entity count, the blueprint's own game version, and the loaded mods without `base` ("no game data loaded" when there is no DB).
- Selection lists at most five names with counts, most frequent first, then "…". It is "none" when nothing is selected or the document is not the active one.
- **Editor facts**, so the agent knows what is not in the string without a tool call: a variant document gets `Variant of "<base title>": the layout comes from the base, and you cannot change a variant (get_guide variants).`; a blueprint with sub-blueprint instances gets `Sub-blueprints: n instances (<titles with counts, JSON-quoted>); their entities are locked (get_guide sub-blueprints).`; a blueprint with parameter entries gets `Parameters: n (i id, m number) (get_guide parameters).` Each line is left out when it does not apply. Titles are the instances' titles when last synced (11 § Instance).
- The Warnings line appears only when the Analysis panel's result is for the open blueprint, so the block never waits for an analysis. It totals the warning occurrences per code.
- The renderer sends the context block and the user's text. The main process adds the instructions: as `systemPrompt` in `session/new`, or, for an agent without that capability, before the first prompt of each session. The transcript shows only what the user typed, not the block.

## Permissions

- MCP read tools: allowed automatically.
- MCP write tools: allowed automatically. They only create proposals, and applying a proposal always needs the user.
- ACP `fs/read_text_file` and `fs/write_text_file`: allowed only inside the session scratch directory. Anything else is denied without prompting. The path must be absolute; it is resolved, and the deepest existing part is also resolved through symlinks and junctions, and both must stay inside the directory. Writes are limited to 8 MB.
- Any other agent tool that the adapter routes through `session/request_permission` (for example web fetch or shell): shown to the user with the options the agent offers (typically **Allow once / Always for this session / Deny**). Defaults to deny when the panel is closed. The main process answers `cancelled` without asking when no window listens for agent events, when the user dismisses the prompt, and for every pending request of a session on `session/cancel`, stop or process exit.
- Global setting "Agent may use web search" (off by default).

As built (M6 step 5): the agent settings are in `settings.json` → `agent` next to the custom command: `allowScreenshots`, `allowWebSearch` and `noticeAccepted` (booleans, all `false` by default), and `model` / `effort` (§ Model and reasoning); anything else is ignored. The renderer reads and changes them through `agent.getPreferences()` / `setPreferences(patch)`; the ⚙ button on the Agent tab's status line shows the Model and Reasoning pickers and the two switches, and the Settings dialog (04 § Settings) shows the same ones.

- **Web search:** the session's built-in tools (§ Session setup) are `WebSearch` and `WebFetch` while it is on, none while it is off. The setting applies to new sessions, so the switch says to restart the agent.
- **Screenshots:** `render_snapshot` works only while `allowScreenshots` is on, and only for the item the user has on screen: it returns the canvas as it is (view, zoom, overlays) as an MCP image block after the JSON text. `area` is not supported. Otherwise it fails with `disabled` and suggests `get_ascii_map`.

## Privacy

- Data sent to Claude: the context block, tool results (names, numbers, small JSON), and the user's messages. No game assets, except optional snapshots of the user's own blueprint when enabled (see [03](03-game-assets.md#licensing-note)).
- The panel shows a one-time notice explaining this before the first session starts.

As built: the Agent tab shows the notice instead of the input until the user presses **Continue** (`noticeAccepted`). It says what is sent (messages, a summary of the document, tool results), that the app never sees Claude credentials, that no game files are sent, that screenshots are sent only when allowed, and that the agent can only propose changes.

## UI

- Chat transcript with streamed markdown, collapsible tool-call cards (name, args, result preview) and a thinking indicator.
- Input box with quick actions: "Explain this blueprint", "Find bottlenecks", "Suggest improvements", "Explain selection". Actions that fit the selection follow them (`quickActions` in `src/core/agent/quick-actions.ts`, by the prototype types of the selected entities): "Explain this circuit" for combinators, "Check this balancer" for splitters and "Check this station" for a train stop. Their label is short and the message they send names the tool to use (`explain_network` and `sim_run`, `check_balancer`). The base four keep their place, so `agent-quick-0` … `agent-quick-3` stay the same.
- Status line: agent connected / starting / error, model name if reported, and Stop button. As built: the name of the session's current model value (for example "Opus 5.5"), right of the status, once the document has a session.

As built (M6 step 3):

- The chat is the **Agent** tab of the right side panel, next to Inspector and Analysis. It shows the active document's transcript; each document keeps its own transcript in memory (not saved).
- The transcript (`src/core/agent/transcript.ts`) joins consecutive message and thought chunks, updates tool cards in place by tool call id, and keeps one plan, replaced on each update. Thoughts are a collapsed "Thinking" item. A turn that ends other than `end_turn` adds a "Stopped" line; a failed prompt adds the error in red.
- **Markdown:** a small subset parsed in core (`markdown.ts`): paragraphs, headings, fenced code (an unclosed fence runs to the end while streaming), bullet and numbered lists, quotes, inline code, bold, italic and links. It renders as React elements, never HTML. Only `https:` links are clickable, and they open in the browser through the window-open handler.
- **Input:** Enter sends, Shift+Enter adds a line. While a turn runs, Send becomes **Stop** (`session/cancel`) and the quick actions hide. The agent starts on the first message, not when the tab opens.
- **Permission prompt:** an inline card with the agent's options and **Dismiss** (answers `cancelled`). After an answer, the card shows the chosen option. A request that arrives while the Agent tab is not shown is denied at once.
- **Status line:** "Not started", "Starting the agent…", "Connected: <title or name> <version>" ("Working" during a turn), or the error. On an error it offers **Restart agent**, the message and a collapsible stderr tail. When the agent reports `auth_required` it explains how to log in to Claude Code instead, with **Retry**.

## Failure handling

- The agent process exits → the panel shows the error and stderr tail, and a "Restart agent" button. The document is unaffected.
- A tool call refers to a stale `entity_number` (the user edited the document meanwhile) → the tool returns a structured error and the agent re-queries.
- Timeouts: 30 s per tool call. Analysis tools on huge blueprints return partial results with a `truncated` flag.

## IPC

The renderer reaches the agent through `BridgeApi.agent` (`src/core/ipc.ts`); the shapes are in `src/core/agent`. The main process converts ACP messages into compact app types, so the renderer never imports the ACP SDK:

- `getStatus()`, `start()`, `stop()`. `AgentStatus` is `{ state: 'stopped' | 'starting' | 'ready' | 'error', agent?: { name, version?, title? }, message?, stderrTail?, authRequired? }`.
- `prompt(docId, text)` resolves to the ACP stop reason when the turn ends, and rejects when the prompt fails. `cancel(docId)`.
- `respondPermission(requestId, optionId | null)`; `null` means dismissed (`cancelled`).
- `onToolCall(handler)`: the renderer's tool host (see § Blueprint tools); the handler's `ToolResult` goes back to main.
- `newChat(docId)`: see § New chat and history.
- `onEvent(listener)`: `status`, `update` (`message`, `user-message`, `thought`, `tool-call`, `tool-call-update`, `plan`; tool input and output are previews of at most 2,000 characters), `permission`, `permission-closed`, `turn-end`, `turn-error` and `session` (`{ docId, options }`: the session's select config options, after `session/new` and the choices are applied, after a settings change and on `config_option_update`). Other ACP updates (modes, commands, usage) are ignored for now.

Main checks every renderer argument: a document id is a non-empty string of at most 64 characters, a prompt at most 100,000 characters.

An ACP `auth_required` error from `session/new` sets the status to `error` with `authRequired: true`. The failed session is forgotten, so the next prompt (after the user logs in) tries again.

## Testing

- A fake ACP agent (scripted JSON-RPC over stdio, `tests/fake-agent/fake-acp-agent.mts`) for deterministic end-to-end tests of the chat, permission and proposal flows. It runs with Node 24 or Electron's Node (TypeScript type stripping) and takes its script as JSON text in the first argument (inline, so it never reads a file it is pointed at): one list of steps per prompt turn (message and thought chunks, tool calls and updates, plans, permission requests, file reads and writes, delays, waiting for cancel, exit). It can also act as an MCP client of the session's HTTP server (list tools, call a tool). It reports the results of client and tool calls back as message chunks, and echoes the prompt once the script runs out. The script can also give every session `configOptions` (it answers `session/set_config_option` and records each call), advertise `sessionCapabilities.systemPrompt` and `close`, change an option itself (`config_option_update`), and report the session request, the config calls and the closed sessions. Turns count per session, so a new chat starts at the first turn again.
 E2E tests point `settings.json` → `agent.command` at it.
- Contract tests for every MCP tool's input and output schema.
