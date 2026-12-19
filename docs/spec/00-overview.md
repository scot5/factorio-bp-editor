# 00 — Overview

## Problem

Blueprint strings are opaque. Inside the game you can place them and look at them, but it is hard to answer questions like "what does this build need?", "what does it produce per minute?" or "where is the bottleneck?". Bulk edits are also hard, for example swapping every tier of an entity, re-targeting recipes or fixing circuit conditions. Web tools exist, but they use bundled or outdated assets and do little analysis.

## Goals

1. **Lossless import/export** of every blueprint-string type Factorio produces, including blueprint books.
2. **Faithful visualisation** using the user's own game assets, so the result looks like the game.
3. **Useful analysis**: materials, rates, power, throughput, networks, and problems.
4. **Practical editing** with undo/redo that covers the common in-game blueprint edits, plus bulk operations the game lacks.
5. **Optional AI assistance** through Claude over ACP. The agent reads and edits blueprints through tools. The user stays in control of every change.

## Non-goals (for now)

- Simulating the factory tick by tick (items, fluids, power, rail pathing). Analysis is steady-state math only. The one exception is the circuit debugger ([09](09-circuit-debugger.md)), which simulates circuit networks tick by tick against a user-written scenario.
- Reading or writing the game's binary `blueprint-storage-2.dat` library file. Strings only.
- Full fidelity rendering for every mod's custom graphics. Mods are supported on a best-effort basis through the data dump (see [03](03-game-assets.md)).
- Multiplayer or cloud sync.
- Mobile or web builds. Desktop only: Windows, macOS and Linux ([01](01-architecture.md#packaging-and-updates)).

## Users

- **Players** who collect blueprints and want to understand them before placing.
- **Designers** who build and tune production blueprints and want ratio and throughput checks.
- **Curious players** who want to ask an agent to explain or improve a design.

## Core user flows

1. Paste a string (or open a `.txt` file, or drop it on the window) → the blueprint renders → the analysis panel fills in.
2. Paste or import a book → it becomes a folder in the library, with an entry per blueprint → open one to view, analyse and edit it; export the folder as a book again.
3. Make edits → **Export** copies the new string to the clipboard.
4. Open the agent panel → ask a question → the agent calls tools → the answer appears, possibly with a proposed change → the user previews the diff → Accept or Reject.

## Milestones

| M | Scope |
| --- | --- |
| **M1 — Codec** | Decode/encode library with round-trip tests against a corpus of real strings. CLI-free, pure TypeScript. |
| **M2 — Viewer** | Electron shell, paste/import, book tree, canvas with **icon-on-footprint** rendering (entity box + item icon), pan/zoom, entity inspector. |
| **M3 — Assets** | Factorio install detection, data dump, real sprite rendering for common entity types (machines, belts, inserters, pipes, poles, chests, rails). |
| **M4 — Analysis** | Counts, bill of materials, power, recipe rates, belt throughput, validation. |
| **M5 — Editor** | Selection, move/rotate/mirror/delete, palette placement, property editing, wires, undo/redo, export. |
| **M6 — Agent** | ACP client, MCP blueprint tool server, chat panel, proposed-change review. |
| **M7 — Polish** | Remaining sprite types, upgrade/deconstruction planners, blueprint diff view, settings, packaging and auto-update. |
| **M8 — Library** | Local blueprint library with folders and search, persistent undo history and agent chat ([08](08-library.md)). |
| **M9 — Circuit debugger** | Tick-by-tick circuit simulation with scenarios and scripted trains, breakpoints, step back, watches, canvas probes, shared scenario library, agent tools ([09](09-circuit-debugger.md)). |

| **M10 — Variants** | Variants of a parametrised library blueprint that keep their own values and follow updates to it ([10](10-variants.md)). |
| **M11 — Sub-blueprints** | Library blueprints and variants placed inside other blueprints as linked instances, updated when their source changes ([11](11-sub-blueprints.md)). |

M1 is the foundation for everything else. M6 depends only on M1, M4 and M5, so it can start before M7.

**Status:** M1–M8 are done and shipped in 0.1.0, the first release. Gaps that remain are listed as "Not yet" in the area specs.

## Decisions (formerly open questions)

Answered by the user on 2026-11-29:

- **Library:** yes. Saving a document saves it to a local library (folders and search), shown in the left side panel; saving an entry again overwrites it, and its undo history and agent chat persist with it. See [08](08-library.md).
- **Mod-aware rendering:** the user's active mods (as built). No "vanilla + expansions only" option.
- **Agent authentication:** the Claude Code CLI login only, through the ACP adapter; no API-key field. See [07](07-agent-acp.md#authentication).
- **Packaging:** all platforms, no code signing, auto-update wanted ([01](01-architecture.md) § Tech stack).
- **Side panels:** IntelliJ-style tool window stripes, one tool window per side, collapsible ([04](04-visualization.md#side-panels)).
- **Settings:** no theme choice.

Answered by the user on 2026-11-30:

- **Circuit debugger:** yes ([09](09-circuit-debugger.md)). The world around the circuits comes from a scenario (no item physics). Trains follow a scripted timeline (no rail pathing). Breakpoints, step back, watches with a graph, canvas probes and agent access are all in scope. Scenarios are saved with the library entry and can also go into a shared scenario library, binding to another blueprint's entities when applied. The blueprint stays editable while debugging (hot reload). The UI is a Debug tool window plus a timeline strip.

Answered by the user on 2026-12-07:

- **Blueprint variants:** yes ([10](10-variants.md)). A variant changes a library blueprint's parameter values, names and formulas, the settings of single entities (a station name, say), label, description and icons, and can leave entities out (2026-12-17), and nothing else. It is stored as those changes only, so it follows every update to its base. Its exported string stays parametrised for numbers: the game still asks for them, with the variant's value filled in. Id values are filled in instead, since the game cannot pre-fill an id parameter (checked in game; decided the same day): the entry stays listed, unticked. Extended on 2026-12-08: a variant can also rename parameters, set an id parameter to another placeholder, set dependent parameters (which keep their formula), and set signals and amounts that are no parameter; parameters without a name are listed under a collapsed Other values section. Extended on 2026-12-17: a variant can exclude entities of its base. They are drawn faded in the variant and left out of its string with their wires, and parameters only they used are unticked.
- **Sub-blueprints:** yes ([11](11-sub-blueprints.md)). Library blueprints and variants can be dropped onto a blueprint as instances, several variants of one base in the same parent. Instances are locked (moved, turned, swapped and deleted as a unit, or detached into plain entities). Saving a source asks to update every blueprint that uses it, directly or indirectly, all ticked, with a diff preview. Skipped ones show an "out of date" bar when opened. One instance can have parameter values, names and formulas of its own, kept over updates (2026-12-13).

Answered by the user on 2026-12-09:

- **Folders replace books:** a library folder is the library's form of a blueprint book, and a book string is only an import and export format ([08 § Folders and books](08-library.md#folders-and-books)). A document is always one blueprint or planner. Importing a book string makes a folder tree; a folder exports as a book string. Folders keep a manual slot order, like a book, and carry the book's label, description, icons and active slot. Existing book entries are converted into folders on first start. When a folder with variants is exported, the app asks whether to export the bases only, each base with its variants as a nested book, or the variants as slots next to their base.

Answered by the user on 2026-12-10:

- **Replacing a folder from a book string:** each item of the pasted book replaces the library entry it matches, as Replace from string does for one blueprint (same entry, sub-blueprints relinked, an undo step in its history), and nested books the subfolders they match ([08 § Replacing a folder](08-library.md#replacing-a-folder)). An item is matched **by label first, then by slot**. An item that matches nothing is added. The folder's entries and subfolders the book does not have are **kept or deleted as the user chooses in the dialog**, one by one.
