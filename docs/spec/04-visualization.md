# 04 — Visualisation

## Layout

```
┌───────────────────────────────────────────────────────────────────────────┐
│ Toolbar: Import · Export · Undo/Redo · Tools · Overlays · Zoom · Agent ⧉  │
├────────────┬──────────────────────────────────────────────┬───────────────┤
│ Contents   │                                              │ Inspector     │
│            │                 Canvas                       │ (selection)   │
│ Palette    │                                              ├───────────────┤
│ (edit mode)│                                              │ Analysis      │
│            │                                     minimap  │               │
├────────────┴──────────────────────────────────────────────┴───────────────┤
│ Status: cursor tile · selection count · warnings · game/assets status     │
└───────────────────────────────────────────────────────────────────────────┘
```

The agent panel docks on the right as a tab next to Analysis, or opens as a separate window.

The toolbar's button groups (file, undo/redo, view, selection, clipboard, wires) each stay on one row; on a narrow window (down to the 900 px minimum) whole groups wrap to a second row, and the open-document tabs move there first. The tabs scroll sideways when there are more than fit.

## Settings

The ⚙ button at the right end of the status bar, or `Ctrl+,`, opens the **Settings** dialog (`SettingsDialog.tsx`). There is no theme choice (user decision, 2026-11-29).

- **Game:** the install the app reads, with its version and folder, and whether it was **found automatically** or is a **chosen folder** (`AssetStatus.install.chosen`). **Choose folder…** opens the folder picker; a folder that is not a Factorio install is refused with a note, and Cancel changes nothing. **Find automatically** (only for a chosen folder) forgets it (`settings.json` → `gamePath`) and runs detection again (03 § Prototype data). **Load game data** (or **Reload game data** once loaded) is the same action as in the status bar: it starts the game, so only on this click. The buttons are disabled while detecting or loading.
- **Agent:** the same settings as the Agent tab's ⚙ (07 § Permissions, § Model and reasoning), saved the same way. The model and reasoning lists are those of the last session the agent reported, else the fallback aliases.
- Test ids: `settings-button`, `settings-dialog`, `settings-game` (`data-state` = the asset state), `settings-game-install`, `settings-game-path` (`data-chosen`), `settings-choose-game`, `settings-detect-game`, `settings-load-game`, `settings-close`.

## Side panel

The right side shows the **Inspector**, **Analysis** or **Agent** tool window, chosen in its stripe (§ Side panels).

**Collapsible sections** (Analysis tab; `src/renderer/panels/Section.tsx`, `store/sections.ts`):

- The tab is built from sections at two levels: **reports** (Validation, Inventory, Production, Logistics, Power, Circuits, Compare) and the **lists** inside them (Bill of materials, Entities, Machines, Outputs, Consumers, …). Each header is a button with a chevron and `aria-expanded`; Enter and Space toggle it. Short key-value summaries and pickers (surface, rate unit, research levels) sit at the top of their report's body and are not collapsible.
- **Header summaries** stay visible when a section is collapsed: lists show their row count, reports a key figure (Validation "11 errors · 3 warnings", Inventory "4,531 entities", Production "126 machines", Logistics "2,561 belts · 569 inserters · 7 limited", Power "96.6 MW peak", Circuits "5 red · 3 green", Compare "+6 · −3 · ~6" or "not comparing"). A report or list that holds warnings (unpowered entities, under-supplied flows, failed surface conditions) shows its header in the danger colour, and the report summary names them ("12 under-supplied", "3 unpowered"), so warnings are not hidden by collapsing. Machines limited by their inserters (06 § 3) are not shown as warnings: a mall's machines run far below full speed by design, so the list is long and mostly expected there. When space is short the summary is truncated, never the title.
- **Header actions** (for example the bill of materials "Copy") sit beside the toggle, not inside it.
- **Defaults:** everything is open except the long **Entities** and **Tiles** lists the validation **Notes** (info-level findings such as belt ends, which every balancer has) and the logistics **Fluid segments**. Warning lists are open by default like the rest.
- **Validation first:** the Validation report (06 § 6) opens the tab, so problems show before the long inventory lists. Its lists (Errors, Warnings, Notes) let long labels wrap instead of truncating, since each row is a sentence, and keep the icon's space when a prototype has no icon (unknown names).
- **Collapse all / Expand all** at the top of the tab apply to every section shown this session, nested lists included (a list inside a collapsed report still counts).
- **Persistence:** the open/closed choice is saved per section id (`inventory`, `inventory.entities`, `production.under`, `power.consumers`, …) in `settings.json` (01 § Persistence), one set for the whole app, not per blueprint. Sections never toggled follow their default, so new sections pick up their default after an update. Renaming a section id resets that section to its default.
- The Inspector keeps plain headers: its sections are short and change with the selection.

## Side panels

**Tool window stripes** (user decision, 2026-11-29: "like IntelliJ"; `PANEL_TOOLS`, `openTools`, `sanitizePanels` in `src/core/panels.ts`, `components/ToolStripe.tsx`, `store/panels.ts`):

- Each side has a 32 px stripe of icon buttons on its outer edge, one per tool window. Left: **Library** ([08](08-library.md#library-panel)) and **Blueprint** (Contents above Palette). `B` (palette search) opens the Blueprint tool window first when another one is shown. Right: **Inspector**, **Analysis**, **Agent**, and later **Debug** ([09](09-circuit-debugger.md#ui); not built yet).
- One tool window per side is open at a time. Clicking another tool's icon switches to it; clicking the open tool's icon collapses the side to its stripe, and clicking any icon opens it again at its saved width. The canvas takes the room.
- The buttons are toggle buttons (`aria-pressed`) labelled with the tool's name, with test ids `tab-<tool>` (`tab-library`, `tab-blueprint`, `tab-inspector`, `tab-analysis`, `tab-agent`); the stripes are `stripe-left` / `stripe-right`. Defaults: Blueprint and Inspector open.
- The open tool per side is saved with the widths (`panels.open: { left?, right? }`, a tool id or null for collapsed; only sides the user changed). Main keeps only known tool ids of that side.

**Widths:** both side panels can be resized, mainly so the agent chat and the inspector forms get room (`src/core/panels.ts`, `store/panels.ts`, `components/PanelResizer.tsx`).

- **Handle:** a 4 px strip just inside the panel's inner edge. It is a `<button>` labelled with the current width ("Resize the right panel (420 px)"), so it is focusable and interactive without a custom `separator` widget. It never covers the canvas, so box-selects and pans that start at the canvas edge still work. Drag it to resize. With the handle focused, the arrow keys move it 16 px (Shift: 64 px) in the arrow's direction. Double-click resets the default.
- **Defaults and limits:** left 256 px (minimum 200), right 320 px (minimum 280). The canvas keeps at least 320 px, so a panel can grow only up to the window width minus both stripes, the other panel (0 when collapsed) and 320 px.
- **Narrow windows:** when the window becomes too narrow for the saved widths, the panel with more room above its minimum shrinks first, then the other, down to both minimums. The saved widths stay as they are, so widening the window brings them back.
- **Persistence:** the widths are saved in `settings.json` (01 § Persistence) when a drag ends or a key is pressed, not on every pointer move. A side never resized keeps following the default.
- **Canvas:** the Pixi renderer follows its host element's size (a `ResizeObserver`), not only window resizes. The camera keeps its world position at the top-left, so the view does not jump while dragging.

## Canvas

- World unit = 1 tile. Render at 64 px per tile × zoom, to match high-resolution sprites.
- Zoom range from 1/32 (overview of huge blueprints) to 4×. Zoom to the cursor with the mouse wheel. Pan with middle-drag, space-drag or the arrow keys.
- "Fit to blueprint" on load and with `F`.
- Background: tile grid with chunk lines every 32 tiles. Show the blueprint's `snap-to-grid` box when it is set.
- Draw tiles (concrete, landfill, foundations) beneath entities, using their tile sprites from 1/4 zoom up (at most 20,000 visible tiles; see 03 § Remaining types) or flat colours (zoomed out, no game data, or while sheets load).

### Layer order

1. Tiles (flat colours, then tile sprites), then footprints of entities without sprites
2. Rail passes, each over all rails: stone path background, stone path, ties, signal rail pieces, backplates, metals (the game's `rail-stone-path-lower` … `rail-metal` render layers)
3. Ground patches (integration patches, belts, train stop rail overlays, ground-level signal structures)
4. `lower-object` (loader structures)
5. Entity shadows (including the shadows of elevated rails)
6. Entity bodies by render layer, each pass in y order: `lower-object-above-shadow` (also `lower-object-overlay`), `object-under`, `object` (most bodies), `cargo-hatch`, `higher-object-under` (inserter hands), `higher-object` (train stop tops), `above-inserters`. The pass comes from the sprite's own `render_layer` where the dump gives one, else from the type (see 03 § Sprite definitions)
7. Elevated rails and elevated signals, in the same passes as ground rails plus a fence pass, then other elevated objects
8. Wires (copper, then red, then green), above every sprite pass and under icons and arrows of entities without sprites. Each wire is a cubic Bézier between its two end points (03 § Wire connection points) that sags downwards by up to 0.94 tiles, less for shorter and steeper wires, straight when vertical (the Factorio Blueprint Editor's curve). Colours `#cf7c00`, `#c83718`, `#588c38`. The width is fixed on screen, 1.5 px, growing to at most 4 px when zoomed in (0.04 tiles). The curve is drawn as straight pieces about 10 px long, since Pixi's own Bézier tessellation is too coarse in tile units. Wire shadows are not drawn. Implemented in `scene.ts` (`drawWires`); `wireSegments` in `src/core/sprites/wires.ts` computes the end points once per layout and game data
9. Overlays (see below), including the diff overlay
10. Selection, then the highlighted circuit network's wires (drawn over the selection tint so they stay visible), hover, ghost previews (the place tool's ghost, then the wire tool's wire in hand, 05 § Tools)

### Level of detail

The renderer must stay smooth (≥ 50 fps pan/zoom) for blueprints with **20,000 entities** on mid-range hardware. The e2e test "stays responsive with a 16,937-entity blueprint" checks a median frame below 20 ms locally, and below 50 ms on CI: the GPU-less Windows runner renders in software and measured up to 31 ms.

- Below about 1/4 zoom: skip shadows and wires (wires still show while the wire tool is held, 05 § Tools), and draw entity bodies as coloured footprints from a per-type palette.
- Wires are drawn from 1/4 zoom up, and at every zoom while the wire tool is held, in both sprite and footprint mode, with or without game data: those whose curve box meets the view (a spatial index of the boxes, so a wire crossing the view with both ends outside still shows), at most 20,000 per frame. The drawn count is on the canvas element as `data-wires`, for tests.
- A highlighted circuit network (see § Overlays) is drawn at every zoom, since a network is worth seeing zoomed out: its wires in their colour at 1.5 × the normal width over a white halo 3 px wider, at most 20,000 wires. The count is on the canvas as `data-wire-highlight`.
- From 1/4 zoom (16 px per tile) up, entities with game graphics are drawn as sprites, at most 6,000 visible entities (otherwise footprints). Entities without graphics, and those whose sheets are still loading, keep a footprint and icon (and their direction arrow). Inserters show their facing through the arm, so they have no arrow in sprite mode. Implemented in `src/renderer/canvas/scene.ts`, using pooled sprites for visible entities only: one pool per pass above, in that order (`DrawLayer` in `src/core/sprites/types.ts`).
- Shadows are drawn as one group at 50 % opacity (an `AlphaFilter` on the shadow layer), so overlapping shadows do not get darker, as in the game.
- Below about 1/16 zoom: a single pre-rendered bitmap of the whole blueprint, updated in the background after edits.
- Cull entities outside the viewport using a spatial index (uniform grid of 32×32 chunks).

## Overlays (toggle each)

| Overlay | Shows |
| --- | --- |
| Recipe icons | Recipe icon on each crafting machine (like alt-mode) |
| Alt-mode info | Inserter filters, chest filters, train stop names, module icons |
| Belt flow | Arrows on belts. Optional item colouring from analysis |
| Circuit networks | Red/green networks highlighted, with network ids. **Done so far:** clicking a network in Analysis → Circuits selects its entities and highlights its wires (`selectNetwork` in `store/documents.ts`, `Scene.setWireHighlight`); any other selection change clears the highlight. Not done: a toggle that shows every network with its id on the canvas |
| Power | Pole supply areas, unpowered entities in red |
| Logistics | Roboport construction and logistic areas |
| Beacons | Beacon effect areas and how many beacons reach each machine |
| Warnings | Markers from validation (06) |
| Circuit debugger | In debug mode (09 § Canvas in debug mode): wires carrying signals brighter and thicker, empty ones dimmed; lit lamps, enabled marks and output badges. Two checkboxes in the Debug tool window, both on by default |
| Heatmap | Any per-entity numeric metric from analysis (for example utilisation) |
| Diff | While comparing (Analysis → Compare, 06 § 7): added entities tinted green (`#7bd389`), changed ones yellow (`#f5d33d`), removed ones as red outlines (`#ff6b5b`) where they were, shifted by the alignment offset. Drawn at every zoom above the entity layers and below the selection; on by default, with a checkbox in the Compare section. The counts are on the canvas as `data-diff` (`added,changed,removed`, empty when off) |

## Interaction (view mode)

- Hover shows a tooltip: entity name, quality, recipe, position, direction. Names are the game's display names (English, from the locale files) when game data is loaded, the internal names otherwise. The Inspector does the same: the entity's display name with its internal name beside it in muted mono when they differ, display names in the selection counts (internal name as the tooltip) and for a read-only recipe.
- Click selects. The inspector shows every property, including raw JSON (read-only in view mode).
- Shift-click or drag-box selects several entities. The inspector shows a summary.
- A click or box on a sub-blueprint member selects its whole instance, and `Alt`+click selects the one member, read-only ([11 § Canvas and UI](11-sub-blueprints.md#canvas-and-ui)). The Contents tool window lists the shown blueprint's sub-blueprints below the shown item (05 § Blueprint commands).
- Dragging a selected entity moves the whole selection. The selection outline follows the pointer in whole tiles (2-tile steps when the selection holds rail-grid entities), and releasing commits one `moveEntities` step. Escape cancels the drag. Clicking a selected entity without dragging selects only that entity.
- Clicking a row in the analysis panel (for example "12× electric-mining-drill") highlights those entities on the canvas. A circuit network row also highlights the network's wires.

## Rich text

Labels, descriptions, train stop names and the like use Factorio rich text. Support `[item=…]`, `[entity=…]`, `[recipe=…]`, `[fluid=…]`, `[virtual-signal=…]`, `[img=…]`, `[color=…]…[/color]`, `[font=…]…[/font]`. Unknown tags show as plain text.

## Theming

Dark theme by default, styled like the game UI but without copying its graphics. Light theme optional.
