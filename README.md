# Factorio Blueprint Editor

A desktop application for **analysing, visualising and editing Factorio blueprints**, with an optional AI agent (Claude, via the Agent Client Protocol) that can help you understand and change them.

> Status: **0.1.0**, the first release. Download it from [Releases](https://github.com/scot5/factorio-bp-editor/releases/latest).

## What it does

- **Import / export** blueprint strings exactly as Factorio produces them (`0` + base64 + zlib + JSON). Supports blueprints, blueprint books, deconstruction planners and upgrade planners.
- **Visualise** blueprints on a zoomable, pannable canvas, using the real game sprites and icons from your local Factorio install.
- **Analyse**: entity and item counts, bill of materials, production rates and ratios, power usage, belt throughput, circuit networks, and validation warnings.
- **Edit**: place, move, rotate, mirror and delete entities. Change recipes, filters, circuit conditions and wires. Upgrade or downgrade tiers. Edit labels, icons and book structure. Full undo/redo.
- **Library**: save blueprints, books and planners locally, in folders with search. Undo history and agent chat are kept with each entry.
- **Agent (optional)**: connect Claude through ACP to ask questions about a blueprint ("why is this smelter column starved?") or ask for edits ("swap all yellow belts for red and add beacons"). Edits come back as proposed changes for you to review, accept or reject.

## Tech stack

| Concern | Choice |
| --- | --- |
| Shell | Electron |
| UI | React + TypeScript, built with Vite (`electron-vite`) |
| Rendering | PixiJS (WebGL) |
| State | Zustand + Immer (patch-based undo/redo) |
| Agent | Agent Client Protocol (ACP) client, talking to the Claude Code ACP adapter |
| Tests | Vitest (unit), Playwright for Electron (end-to-end) |
| Package manager | pnpm |

**Why not Next.js?** Next.js can run inside Electron (e.g. Nextron), but only as a static export. Its server features (SSR, server components, API routes) do nothing in a desktop app; the Electron main process fills that role. Plain React with Vite starts faster, has simpler routing and a smaller build. The reasoning is in [`docs/spec/01-architecture.md`](docs/spec/01-architecture.md#why-react--vite-instead-of-nextjs).

## Factorio assets

The app does **not** ship any Factorio graphics. At runtime it reads sprites, icons and prototype data from your own installation (default detection covers Steam library folders, for example `D:\SteamLibrary\steamapps\common\Factorio`). The game path can be changed in settings. Without a Factorio install, the app falls back to simple shapes and labels.

See [`docs/spec/03-game-assets.md`](docs/spec/03-game-assets.md).

## Install

Download the installer for your platform from the [latest release](https://github.com/scot5/factorio-bp-editor/releases/latest):

| Platform | File |
| --- | --- |
| Windows (x64) | `factorio-bp-editor-<version>-setup.exe` |
| macOS (Apple silicon) | `factorio-bp-editor-<version>-arm64.dmg` |
| Linux (x64) | `.AppImage` or `.deb` |

The builds are **not code-signed**, so the first start shows a warning:

- **Windows:** SmartScreen says "Windows protected your PC". Click **More info → Run anyway**.
- **macOS:** right-click the app, choose **Open**, then confirm.

**Updates:** the app checks for new releases at start-up and every 6 hours. On Windows and with the AppImage, updates download in the background and install when you quit (or at once with **Restart to update**). On macOS and with the .deb, the status bar links to the new release so you can download it.

## Using it

1. Click **Import** (or press `Ctrl+V`) to paste a blueprint string, or drop a `.txt` file on the window.
2. Click **Load game data** to use the sprites, icons and prototypes from your Factorio install. Factorio must be closed while it runs. The first load takes about half a minute; after that the data is cached, and the app offers to reload it when the game version or your mods change.
3. Edit, then **Export** to copy the new string, or **Save** (`Ctrl+S`) to keep it in the library.

### Agent

The agent is optional. It runs Claude Code, which ships with the app, but uses your own Claude Code login:

1. Install [Claude Code](https://docs.claude.com/en/docs/claude-code/overview), run `claude` in a terminal and log in.
2. Open the **Agent** tab in the app and start a chat.

The app never reads or stores your Claude credentials and never sends game files. Edits the agent suggests arrive as proposals: you review the diff and accept or reject them.

## Development

Requires Node.js 24 or later and pnpm.

```sh
pnpm install         # also downloads the Electron binary
pnpm dev             # start Electron with hot reload
pnpm test            # unit tests (Vitest)
pnpm test:e2e        # end-to-end tests (Playwright for Electron)
pnpm lint
pnpm typecheck
pnpm build:win       # or build:mac / build:linux: package the app
```

Contributor guidance is in [`CLAUDE.md`](CLAUDE.md) and the [specification](docs/spec/README.md). Releases are built by GitHub Actions when a `vX.Y.Z` tag is pushed ([packaging and updates](docs/spec/01-architecture.md#packaging-and-updates)).

## Documentation

- [Specification index](docs/spec/README.md)

## Licence

Copyright (C) 2026 the Factorio Blueprint Editor contributors.

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [`LICENSE`](LICENSE) for the full text.

The licence covers this project's own code. The installers also bundle third-party components under their own licences, among them the Claude Code binary used by the optional agent, which is Anthropic's proprietary software and is run as a separate program.

## Legal

Factorio is a trademark of Wube Software Ltd. This project is not affiliated with or endorsed by Wube Software. Game assets are loaded from the user's own licensed copy and are never redistributed.
