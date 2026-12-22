# 01 — Architecture

## Process model

```
┌──────────────────────────── Electron main process (Node) ────────────────────────────┐
│                                                                                       │
│  AssetService ─── reads Factorio install, runs data dump, serves factorio-asset://    │
│  AgentService ─── spawns ACP agent (Claude Code ACP adapter) over stdio               │
│  BlueprintToolServer ─── MCP server exposing blueprint tools to the agent             │
│  SettingsStore / LibraryStore ─── JSON in app.getPath('userData')                     │
│                                                                                       │
└──────────────▲──────────────────────────────────────────────────────▲────────────────┘
               │ typed IPC (contextBridge, preload)                    │ stdio JSON-RPC
┌──────────────┴────────────── Renderer (React) ───────────┐   ┌──────┴──────────────┐
│  Document store (Zustand + Immer)                        │   │  ACP agent process  │
│  Canvas (PixiJS)  ·  Inspector  ·  Analysis  ·  Agent UI │   │  (Claude)           │
└──────────────────────────────────────────────────────────┘   └─────────────────────┘
```

- The **renderer** owns the open documents and the undo history. It is the source of truth for blueprint state.
- The **main process** owns everything that touches the file system, child processes or the network.
- The **agent** never touches renderer state directly. It calls tools on the `BlueprintToolServer`. The server forwards each call to the renderer over IPC and returns the result (see [07](07-agent-acp.md)).

## Source layout

```
src/
  core/          Pure TypeScript, no Electron/DOM imports. Shared by main and renderer.
    codec/       String ⇄ JSON (02)
    model/       Typed blueprint model, normalisation, unknown-field preservation
    geometry/    Positions, directions, bounding boxes, rotation/mirroring
    analysis/    Counts, rates, power, throughput, validation (06)
    edit/        Edit commands as pure functions over the model (05)
    prototypes/  Prototype database built from the data dump (03)
  main/          Electron main process: services, IPC handlers, MCP server, ACP client
  preload/       contextBridge API, typed
  renderer/      React app
    canvas/      PixiJS scene, layers, sprite resolution (04)
    panels/      Contents, library, inspector, analysis, agent chat
    store/       Zustand stores
tests/
  corpus/        Real blueprint strings used for round-trip tests
  e2e/           Playwright Electron tests
```

`core` MUST stay free of Electron, Node-only and DOM APIs, so it can be unit tested quickly and reused (for example in a CLI later). For compression, use `pako` or `fflate` rather than Node's `zlib`.

## Tech choices

| Concern | Choice | Notes |
| --- | --- | --- |
| Build | `electron-vite` | One config for main, preload and renderer. HMR in the renderer. |
| UI | React 19 + TypeScript (strict) | |
| Components | Radix UI primitives + Tailwind CSS | Accessible, unstyled base. |
| Canvas | PixiJS v8 | WebGL batching handles thousands of sprites. `pixi-viewport` or a custom camera for pan/zoom. |
| State | Zustand + Immer | Immer patches drive undo/redo and tell the canvas what changed. |
| Validation | Zod | Runtime schema for imported JSON. Lenient: unknown keys pass through. |
| Compression | fflate | Fast, works in both renderer and Node. |
| Mod zips | `yauzl` | Main process only: reads single entries of downloaded mods' zips by random access (03 § Asset protocol). |
| ACP | `@agentclientprotocol/sdk` (TypeScript ACP library, 2.x) | The client side of the protocol. The agent is `@agentclientprotocol/claude-agent-acp` (07). |
| MCP | `@modelcontextprotocol/sdk` | Blueprint tool server. |
| SAT solver | `cadical-wasm` (CaDiCaL, MIT) | Balancer layout (06 § 9), behind a port in core. A dev dependency until `generate_balancer` runs it in a Web Worker (#200). |
| Tests | Vitest, Playwright (`_electron`) | |
| Packaging | electron-builder, electron-updater | All platforms, unsigned, auto-update from GitHub Releases (§ Packaging and updates). |

### Why React + Vite instead of Next.js

Next.js can run inside Electron only as a static export (`output: 'export'`), for example through Nextron. In that mode its main strengths (server rendering, server components, API routes, image optimisation) do nothing: there is no server, and the Electron main process already does the backend work. What remains is file-based routing, which a single-window editor barely needs, plus extra build complexity and slower dev reloads. React with Vite is the simpler, standard setup for Electron. Revisit only if the project later needs a web version that shares pages.

## IPC contract

All renderer ⇄ main calls go through one typed API exposed by the preload script:

```ts
interface BridgeApi {
  assets: {
    getStatus(): Promise<AssetStatus>;             // install found? dump fresh? versions
    chooseGamePath(): Promise<'chosen' | 'invalid' | 'cancelled'>;  // folder picker; overrides detection
    clearGamePath(): Promise<AssetStatus>;         // forget the chosen folder, detect again
    rebuildPrototypes(): Promise<void>;            // re-run data dump
    getPrototypeDb(): Promise<PrototypeDbSnapshot>;
  };
  files: {
    openBlueprintFile(): Promise<string | null>;   // returns raw string
    saveBlueprintFile(contents: string): Promise<boolean>;
  };
  agent: {                                       // details in 07 § IPC
    getStatus(): Promise<AgentStatus>;
    start(): Promise<AgentStatus>;
    stop(): Promise<void>;
    prompt(docId: string, text: string): Promise<AgentStopReason>;
    cancel(docId: string): Promise<void>;
    respondPermission(requestId: string, optionId: string | null): Promise<void>;
    onEvent(cb: (e: AgentEvent) => void): Unsubscribe;
    // main → renderer: the agent called a blueprint tool (07 § Blueprint tools)
    onToolCall(cb: (call: AgentToolCall) => Promise<ToolResult>): Unsubscribe;
  };
  ui: {
    getSections(): Promise<SectionState>;         // collapsible panel sections (04 § Side panel)
    setSections(state: SectionState): Promise<void>;
    getResearch(): Promise<ResearchBonuses>;      // research levels of the logistics report (06 § 3)
    setResearch(research: ResearchBonuses): Promise<void>;
    getPanels(): Promise<SavedPanels>;            // side panel widths and open tool windows (04 § Side panels)
    setPanels(widths: PanelWidths): Promise<void>;
  };
}
```

Channel names and payloads live in `src/core/ipc.ts` so both sides share the types.

## Security

- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false` in every window.
- A strict Content Security Policy. No remote scripts.
- The custom protocol `factorio-asset://` serves files **only** from inside the configured Factorio `data/` folder, the app's dump cache, and the enabled downloaded mods in the mods directory (their folders, and entries of their zips looked up by exact name with a size cap; [03 § Asset protocol](03-game-assets.md#asset-protocol)). It MUST reject path traversal (`..`), absolute paths and symlinks that point outside the root. A mod folder that is itself a link (a common way to develop mods) is that mod's root.
- Imported strings are untrusted input. Enforce size limits on decode (for example, reject inflated JSON over 64 MB) to guard against zip bombs.
- Labels and descriptions in blueprints may contain Factorio rich text (`[item=iron-plate]`, `[color=red]…[/color]`). Render it with a dedicated parser, never as HTML.
- The agent subprocess runs with the user's permissions. Permission requests from the agent (file writes, terminal commands) go to the user (see [07](07-agent-acp.md#permissions)).

## Persistence

- `settings.json`: game path, agent settings (`agent: { command, args }`, a custom ACP agent command, plus the preferences of 07 § Permissions and § Model and reasoning), the open/closed state of panel sections (`sections`: section id → open; main keeps only string ids up to 64 characters with boolean values, at most 200), the research levels of the logistics report (`research`: `beltStackSize` 1–4, `inserterCapacityBonus` 0–3, `bulkInserterCapacityBonus` 0–11, whole numbers; others are dropped; 06 § 3), and the side panels (`panels: { left?, right?, open?, timeline? }`: widths in CSS pixels, which main keeps as finite numbers, rounded and clamped to the panel's minimum and 4,000; `open` is the tool window per side, a known tool id or null for collapsed; 04 § Side panels; `timeline` is the circuit debugger's timeline height, rounded and clamped to 80–2,000; 09 § Watches and the timeline).
- `prototype-cache/<factorio-version>-<mods-hash>/`: the processed prototype DB and the extracted icon atlas.
- `library/`: the blueprint library (index, entry strings, undo histories, agent chats; [08](08-library.md#storage)), the circuit debugger configs (`entries/<id>.sim.json`) and the shared scenario library (`scenarios/`; [09](09-circuit-debugger.md#persistence)).

## Packaging and updates

User decisions (2026-11-29): all platforms, no code signing (no certificates), auto-update wanted.

- **Targets** (`electron-builder.yml`): Windows NSIS installer (x64); macOS dmg and zip (the architecture of the build machine: Apple silicon on GitHub's `macos-latest`); Linux AppImage and .deb (x64). Each platform is built on its own CI runner, because the bundled Claude Code binary (07) is a per-platform package that pnpm installs for the host only.
- **Unsigned:** Windows SmartScreen warns on first start ("More info → Run anyway"); macOS needs right-click → Open the first time (Gatekeeper). `CSC_IDENTITY_AUTO_DISCOVERY=false` and `mac.identity: null` keep electron-builder from looking for certificates.
- **Icon:** `build/icon.svg` is the source (an original design: a blueprint sheet with a gear and a pencil; no Factorio art); `build/icon.png` (1024 px) and `resources/icon.png` (512 px, the Linux window icon) are rendered from it. electron-builder derives the .ico and .icns from `build/icon.png`.
- **Licence** (user decision, 2026-12-20, #202): GPL-3.0-or-later. `LICENSE` holds the FSF text and `package.json` the SPDX id. The NSIS installer shows it on a licence page on a fresh install (`nsis.license`; electron-builder skips the page on updates), and every package ships it as `LICENSE.txt`: next to the executable on Windows and Linux (`extraFiles`, beside Electron's own licence files), and in `.app/Contents/Resources` on macOS (`extraResources`: `extraFiles` would land in `Contents`, and `Contents/MacOS` holds only code). The app has no About dialog. Dependency licences must be GPL-3.0 compatible (check with `pnpm licenses list --prod`). The bundled Claude Code binary and its SDK (07) are proprietary, and the app runs them only as separate programs through the Apache-2.0 ACP adapter, never importing them, so they are an aggregate, not part of the GPL work.
- **Releases** (`.github/workflows/release.yml`): pushing a tag `vX.Y.Z` that matches `package.json`'s version builds all three platforms and uploads the installers and the update metadata (`latest.yml`, `latest-mac.yml`, `latest-linux.yml`) to a **draft** GitHub release. Publishing the draft is the release; installed apps only see published releases.
- **Updates** (`src/main/updater.ts`, `src/core/updates/`): electron-updater reads the public repository's releases (no token). It runs only in a packaged app, never in development, in tests (`FBE_USER_DATA` set) or with `FBE_NO_UPDATES` set. The first check is 10 s after start-up, then every 6 hours.
  - **auto** (Windows, Linux AppImage): the update downloads in the background (the status bar shows "Downloading version X (n %)") and installs on quit; "Version X is ready · Restart to update" restarts into it at once.
  - **notify** (macOS, where Squirrel.Mac only updates signed apps; Linux .deb): the status bar shows "Version X is available · Download", which opens that version's release page (`releaseUrl`; only a well-formed version makes a tag link, anything else opens the release list).
  - Errors (offline, no release yet) are kept as status but not shown.
- **Bridge:** `updates.getStatus()`, `install()`, `openDownload()`, `onStatus(listener)`; status `disabled | idle | checking | available { version, mode, percent? } | ready { version } | error`.
