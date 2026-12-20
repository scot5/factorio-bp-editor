# 09 — Circuit debugger

A tick-by-tick simulator for a blueprint's circuit networks, with the controls of a code debugger: run, pause, step forward and back, breakpoints on signal values, watches with graphs, and probes on the canvas. The world outside the circuits (chest contents, tank levels, trains arriving at stops) is not simulated. A **scenario** that the user writes supplies it instead.

Decided by the user on 2026-11-30 ([00](00-overview.md#decisions-formerly-open-questions)):

- **Entity model: scenario-driven.** Combinators and the circuit side of every entity are simulated exactly. Readings of the world (contents, charge, levels, hand contents) are values the scenario sets or scripts over time. Nothing moves items, fluids or power.
- **Trains: scripted timeline.** A scenario defines trains that arrive at stops at given ticks with cargo, and that leave on a tick, a condition or a click. The stops react to the circuit (enable/disable, train limit, priority) and output their readings. There is no rail pathing.
- **Tools:** breakpoints (signal compares, AND/OR groups, change and edge triggers, hit counts, tracepoints), step forward and back, signal watches with a graph, canvas probes, and agent access.
- **Persistence:** a blueprint's scenarios, breakpoints and watches are saved with its library entry. A scenario can also be saved to a shared **scenario library** and applied to other blueprints. Its entities are then matched to the new blueprint when it is applied (§ Scenario library).
- **Live edits:** the blueprint stays editable while debugging. Edits take effect from the next tick and the simulation state is kept (hot reload).
- **UI:** a debug mode with a **Debug** tool window in the right stripe, a timeline strip below the canvas, and canvas overlays.

**Status:** steps 1 to 10 of § Build order are built: graph compile, combinator semantics, entity conditions and state, readings, the scenario schema with sources and injections (`src/core/sim/`), the session with history, step back and hot reload, run in a worker (`src/renderer/sim/`), and debug mode: the Debug tool window with the controls, the probe and the "Not simulated" list, the canvas overlays for wires and entity state, the inspector's Debug section, breakpoints with tracepoints and the log, watches with the timeline strip, the scenario editor with sources, injections and overrides, trains and stops, persistence with export and import, and the shared scenario library. Step 11 (agent tools) is built too.

## Principles

- **The simulator is pure core code** (`src/core/sim/`): `compile(layout, lookup, { signals?, db? }) → CircuitGraph` and `step(state, graph, inputs) → state`. It has no DOM, Node or Electron imports, and is deterministic: the same graph, scenario and seed always give the same ticks. Step back, the agent's runs and the tests all rely on that.
  - `step` never changes the state it is given. It returns a new state that shares every network value, output and memory that did not change, so a tick costs about as much as what it changes, not the size of the blueprint.
  - Settings are parsed once per compile (`parse.ts`), never per tick. The settings tables (`src/core/circuit/settings.ts`) are shared with the circuit report (06 § 5), so the two read blueprints the same way.
  - Signals are interned per session (`SignalTable`): each signal gets a small integer id that stays the same across hot reloads.
  - `inputs` is the active scenario bound to the graph (`bindScenario`, § Scenarios): its sources and injections, and from § Trains its trains. Without one, `step(state, graph)` runs the circuits alone.
- **It runs in a Web Worker** (`src/renderer/sim/`), like analysis (01 § Architecture rules), so a long run never blocks the canvas. The renderer only receives the state of the ticks it shows.
- **The document is never changed by the simulator.** Scenario values, overrides and injections live in the debug session and its config, never in the blueprint string. Edits to the blueprint still go through commands (05).
- **The reference is the game.** Every rule in § Circuit semantics has a golden unit test. Rules marked **(verify)** have not been confirmed in game yet. Each one needs an in-game check before the step that builds it lands, and the result is recorded here. Tracked in #167.
- **Degrade gracefully.** Without game data, entity types come from the built-in size table, as in 06 § 5. Entities the simulator does not model still join their networks. They output nothing, and the Debug tool window lists them as "not simulated".

## Tick model

The game updates circuits once per tick (60 per second). The simulator follows it:

1. At the start of tick *t*, every circuit network holds the **sum of the outputs** written to it at the end of tick *t − 1*. Red and green are separate networks. Each network is a connected set of wire connectors of one colour (02 § Wires). A combinator's input (connectors 1/2) and output (3/4) are different connectors, so they join different networks unless a wire joins them.
2. Every simulated entity reads its inputs (the red and green networks on its input connectors) and computes its state and its output for tick *t*.
3. Outputs become visible on the networks at tick *t + 1*. A combinator therefore adds **one tick of delay**, as in the game.
   - Checked in game (2.1.25, 2026-11-30): a value set while paused after tick *t* (a constant combinator switched on, an item put into a chest that reads its contents) is on the network after tick *t + 1*. A decider reading it outputs after *t + 2*, and a lamp reading that output lights after *t + 3*. Every hop is one tick, and scenario values follow the same rule.
4. Then breakpoints are evaluated against the finished tick (§ Breakpoints).

Signals are keyed by `(type, name, quality)`, as 2.x signals are. Normal quality and no quality are the same signal. Values are 32-bit signed integers. Sums and arithmetic **wrap** on overflow, and a signal whose value is 0 is absent from the network.

```ts
interface SignalId { type: string; name: string; quality?: string }  // type 'item' when the blueprint omits it
interface SignalValue { signal: SignalId; count: number }
```

`EntityStateKind` is in § Entities with conditions and settings, `ReadingKind` in § Readings, `SimCondition` in § Scenarios, and `Watch` in § Watches and the timeline.

A network is named by its anchor: the lowest `(entity_number, connector)` end on it. Messages and the UI show the same network numbers as Analysis → Circuits (06 § 5: per colour, by size, then by first member).

## Circuit semantics

What each entity does on the circuit side. Field names are the blueprint's (02). The 06 § 5 parser (`circuitBehaviour`, `conditionText`) is reused to read the settings.

### Combinators

- **Constant combinator:** outputs the sum of its enabled sections' signals while `control_behavior.is_on` is not false. A section's `multiplier` (default 1) scales its counts, rounded toward zero **(verify)**. Edits to it are document edits (hot reload).
- **Arithmetic combinator:** `first_signal` or `first_constant` *op* `second_signal` or `second_constant`, each signal operand read from the networks chosen by `first_signal_networks` / `second_signal_networks` (red, green, or both summed; both by default). The ops are `*`, `/`, `+`, `-`, `%`, `^`, `<<`, `>>`, `AND`, `OR` and `XOR`. Results are 32-bit and wrap. A missing operand signal reads as 0, and an absent operation means `*`. Checked in game (2.1.25, 2026-11-30):
  - Division truncates toward zero (`-7 / 2 = -3`). Dividing by zero gives 0, and so does `-2147483648 / -1`: a special case, not the wrapped value.
  - `%` takes the dividend's sign (`-7 % 3 = -1`, `7 % -3 = 1`), and `x % 0 = 0`.
  - A negative exponent gives 0 (`2 ^ -1 = 0`, `0 ^ -1 = 0`).
  - The shift count is masked to 5 bits (`1 << 32 = 1`, `1 << 33 = 2`, `1 << -1 = -2147483648`), and `>>` keeps the sign (`-8 >> 1 = -4`).
  - `2147483647 + 1 = -2147483648`.
  - **Each** as an input (first or second operand) runs the op once per signal on that operand's networks. With Each as the output, every result is output on its own signal. With a specific output signal, the results are summed into that signal. Each as the output without Each as an input outputs nothing.
  - Everything and Anything are not arithmetic operands. A combinator using them, or an unknown operation, is listed as not simulated.
- **Decider combinator** (2.x): a list of conditions joined with AND/OR, where **AND binds tighter than OR** (`compare_type` joins a condition to the one before it and defaults to `or`). Each condition compares a signal (or Each/Anything/Everything) with a constant or another signal, on the networks it selects. The comparator defaults to `<` and the constant to 0, and a condition without a first signal is false. The outputs are a list of `{ signal, copy_count_from_input, networks, constant }` entries. `else_outputs` apply when the conditions are false. Several outputs of one signal add up.
  - **Everything** is true when every input signal passes, and also when there are no input signals. **Anything** is true when any signal passes, so it is false without inputs (both checked in game). **Each** filters: the outputs apply per passing signal.
  - "Input count" copies the input value from the networks the output selects; otherwise the output is the constant (1 by default). Checked in game: red only gives the red value, also with Each.
  - Rules not checked in game yet **(verify)**:
    - With Each in the conditions, a specific output signal outputs the sum of the passing signals' input values ("input count"), or the constant times the number of passing signals.
    - Each as an output without Each in the conditions outputs every input signal, as Everything does.
    - Anything as an output outputs one signal: the first passing (or input) signal in signal-id order.
    - With Each in the conditions and no signal passing, the else outputs apply as they would without Each.
- **Selector combinator** (2.x): its settings are flat on `control_behavior`, and `operation` defaults to `select`. It reads red and green summed.
  - *Select input*: sort descending (`select_max`, the default) or ascending, then take the given index, from `index_constant` or `index_signal`. An index out of range outputs nothing. Ties are taken in signal-id order **(verify** the game's order). An `index_comparator` other than `=` is not simulated.
  - *Count inputs*: the number of input signals, on `count_signal`.
  - *Random input*: a new pick every `random_update_interval` ticks, and every tick when it is 0 **(verify)**. A pick with no inputs tries again on the next tick. Random uses the session's seeded PRNG, not the game's, so the same seed repeats the same picks, but they will not match the game's.
  - *Stack size*: each input item's stack size, from game data. Without game data the combinator is listed as not simulated.
  - *Time*: the session tick on `game_tick_signal`. `day_tick_signal` and `day_length_signal` come from the scenario's `surface` (§ Scenarios): the day tick is `(surface.dayTick + tick) % surface.dayLength`. Without a `surface` they output nothing.
  - **Not simulated yet**, and listed as such: *rocket capacity*, because it needs item weights that the prototype DB does not store; and *quality filter*, *quality select* and *quality transfer*, until their behaviour is checked in game. Unknown modes are listed too.

### Entities with conditions and settings

Every entity with circuit settings in 06 § 5 gets its circuit side simulated. The condition is evaluated each tick, and its effect is shown as **state** (enabled, lamp on, gate open, the recipe or filters set from signals). It never changes the world: an enabled inserter moves nothing.

- **Conditions** are the blueprint's `CircuitCondition`: the comparator defaults to `<` and the constant to 0. The entity reads the wire colours in its `input_networks` (both by default), summed; a condition has no network choice of its own. Everything and Anything work as in the decider; Each is not allowed and is false. A condition without a first signal is false (checked in game, 2026-11-30, like the other "checked in game" rules below).
- Only entities on a red or green wire get a model; an unwired entity's circuit settings do nothing. The **logistic condition** (`connect_to_logistic_network`) needs no wire. The scenario supplies the logistic network's contents (§ Readings, step 2b); until then the condition is evaluated against an empty network.
- The state, per entity (`src/core/sim/entities.ts`; a field is present only when a setting controls it):

  ```ts
  interface EntityState {
    enabled?: boolean        // the circuit condition (circuit_enabled), any entity type
    logistic?: boolean       // the logistic condition
    on?: boolean             // lamp lit
    colorSignal?: SignalId   // lamp colour, colour mapping mode
    color?: { r; g; b }      // lamp colour, components or packed RGB mode
    closed?: boolean         // power switch connected; rail signal closed
    gateOpen?: boolean       // wall: opens the adjacent gate
    filters?: SignalId[]     // inserter, loader, asteroid collector: filters set from signals
    filter?: SignalId        // pump (fluid), splitter (item)
    stackSize?: number       // inserter hand size
    recipe?: SignalId        // assembler recipe set from signals
    message?: number         // display panel: the index of the message shown
    playing?: boolean        // programmable speaker
    pitch?: number
    inputPriority?: 'left' | 'right' | 'none'   // splitter
    outputPriority?: 'left' | 'right' | 'none'
    harvest?: boolean        // agricultural tower
    plant?: boolean
    ignoreUnlisted?: boolean // turret
    priorities?: SignalId[]  // turret target priorities
    trainLimit?: number      // train stop: the limit set from a signal
    stopPriority?: number    // train stop: the priority set from a signal
  }
  type EntityStateKind = keyof EntityState
  ```

  In the simulator, signals in the state are interned ids; the UI and the agent see `SignalId`s.
- Per entity type:
  - **Lamps:** lit unless a circuit or logistic condition is false. With `use_colors`, `color_mode` 0 (colour mapping) takes the first colour signal present with a positive value, in the order red, green, blue, yellow, pink, cyan, white, grey, black (red before blue checked in game; the rest of the order **(verify)**); the state names the signal, not an RGB value. Mode 1 (components) takes `red_signal`, `green_signal` and `blue_signal` (red and blue together give purple, checked in game), each clamped to 0–255 **(verify)**. Mode 2 unpacks `rgb_signal` as `0xRRGGBB`.
  - **Power switches:** connected while the conditions hold; without a condition, the saved `switch_state`.
  - **Inserters, loaders, asteroid collectors:** enabled. "Set filters" takes the item signals with a positive value. Their order has no effect in game (checked); the state lists them in the game's menu order (below) **(verify** the slot limit). "Set stack size" takes the value of `stack_control_input_signal`.
  - **Belts, mining drills, pumps, assemblers, turrets** and any other entity with `circuit_enabled`: enabled. A pump's "set filter" takes the first fluid signal with a positive value, in menu order.
  - **Splitters:** each priority side (input, output) goes to the side whose condition became true first, and stays there while that condition holds. When both conditions become true in the same tick, neither side has priority (checked in game). So the state depends on the last tick's state as well as the inputs. "Set filter" takes the first item signal with a positive value, in menu order.
  - **Assemblers:** "set recipe" takes the first signal in menu order among those that name a recipe, whatever their values (checked in game). The signal needs a positive value **(verify)**. Without game data, any item, fluid or recipe signal counts, in signal-id order.
  - **Rail signals and chain signals:** closed while the close condition holds.
  - **Gates:** a wall next to the gate carries the circuit settings (`circuit_open_gate`). The wall's state says whether it opens the gate.
  - **Display panels:** the first message whose condition holds is shown (checked in game); none when no condition holds.
  - **Menu order** is the game's: item group, subgroup, then the prototype's `order` string and name, from game data. Items use their item prototype, fluids and virtual signals their signal entry. Recipe signals use the item of the same name, which covers most recipes **(verify** recipes whose menu place differs; the prototype DB does not store recipe order). Without game data, or for a signal the data does not know, signal-id order.
  - **Programmable speakers:** playing while the condition holds. With "signal value is pitch", the pitch is the value of the condition's first signal **(verify)**.
  - **Agricultural towers:** harvest and plant conditions.
  - **Turrets:** "ignore unlisted targets" by its condition. "Set priority list" takes the entity signals with a positive value, highest first **(verify)**.
  - **Train stops:** see § Train stops.
- Not modelled: "set requests" (logistic containers, landing pads, platform hubs), "set research" (labs). An entity whose only circuit use is a reading is listed as not simulated until readings are built (step 2b).

### Readings

A **reading** is an output that reports the world: `read_contents` on containers, logistic, infinity, proxy and linked containers, landing pads and platform hubs; tank contents; accumulator charge; inserter hand and belt contents; roboport counts; rail signal state; mining drill resources; assembler contents and finished recipes; gate and wall state.

```ts
type ReadingKind =
  | 'contents' | 'resources' | 'fuel' | 'ingredients' | 'ammo' | 'train-contents' | 'transfers'
  | 'research-cost' | 'logistic-network-contents' | 'recipe-finished' | 'working' | 'temperature'
  | 'charge' | 'nearby-units' | 'stopped-train' | 'trains-on-the-way' | 'empty-slots'
  | 'launched-rockets' | 'damage-taken' | 'speed' | 'technology-level' | 'signal-state'
  | 'robot-counts' | 'hand-contents' | 'belt-contents'
  | 'logistic-condition'   // not an output: the logistic network's contents, which the logistic condition reads
```

The kinds are the circuit report's reading labels (06 § 5) in kebab case, so the two name them alike. Which readings an entity has follows its settings and the game's defaults (contents are read by default on containers, accumulator charge on accumulators, a storage tank's contents unless `circuit_mode_of_operation` is 0, none: 1, the default, sends the tank's and 2 its fluid segment's **(verify)**; 05 § Inspector editing has the numbers).

- A reading outputs whatever the scenario's **source** for it says at that tick (§ Scenarios). Without a source it outputs nothing, and the Debug tool window marks it "no source". Several sources for one reading add up.
- A source's value for tick *t* is on the network after tick *t*, as an item put into a chest is (§ Tick model).
- Readings go out on connectors 1/2, on the colours in the entity's `output_networks` (both by default). An entity that only outputs readings reads nothing from its networks.
- A reading whose setting chooses one signal (for example accumulator charge on `output_signal`) outputs the sum of the source's values on that signal. When the blueprint leaves the signal out, the game's default is used: `signal-A` for accumulator charge **(verify)**, `signal-T` and `signal-C` for a train stop's stopped train and train count. A reading with several chosen signals (robot counts) outputs the source's signals as given.
  - The source, Set value and override forms show that signal and ask only for a value (decided 2026-12-01). The worker sends it with each entity's readings. A saved source with other signals shows their sum, which is what the reading outputs.
- **Pulse** modes output the value only in the tick it changes; **hold** modes keep it. An inserter's hand contents pulse by default (`circuit_hand_read_mode` 1; 0 holds). A belt's contents pulse by default (`circuit_contents_read_mode` 0; 1 and 2 hold).
- Readings derived from settings, not the world, are computed when no source gives them:
  - An assembler's recipe ingredients when reading ingredients: the saved `recipe`, or the recipe set from signals. Needs game data.
  - A rail signal's state from its close condition: `red_output_signal` = 1 while the circuit closes it, else `green_output_signal` = 1 (default signals `signal-red` and `signal-green`) **(verify)**. Trains are not simulated between stops, so a signal is red because of a train only when it is a stop's entry signal (§ Train stops).
- The logistic condition reads the source of kind `logistic-condition`; without one it sees an empty logistic network.

### Train stops

Train stops are simulated together with the scenario's trains (§ Trains). Every stop is a destination, wired or not. An unwired stop uses its saved settings.

- `circuit_enabled` with `circuit_condition`: the stop is disabled while the condition is false.
- `set_trains_limit` from `trains_limit_signal` (`signal-L` by default): the signal's value, 0 when it is absent, and never below 0 (state `trainLimit`). Without it, the stop's saved `manual_trains_limit`, and no limit when that is absent.
- `set_priority` from `priority_signal` (`signal-P` by default **(verify)**): the signal's value clamped to 0–255 (state `stopPriority`). Without it, the saved `priority` (50 by default).
- Readings: `read_from_train` (the stopped train's cargo, items and fluids with quality), `read_stopped_train` (the train's id on `train_stopped_signal`, T by default), and `read_trains_count` (trains whose destination is this stop, both on the way and stopped, on `trains_count_signal`, C by default). The trains supply them, so they need no source. A source or an override for one still replaces it.
- `send_to_train`: the stop's input signals are passed to the stopped train, where its leave conditions can use them (§ Trains).
- Trains read a stop's state as it was after the last tick, as every entity reads its inputs (§ Tick model). A limit or priority signal written in tick *t* is read by the stop in *t + 1*, and the trains act on it in *t + 2*. Before the stop's first tick, its conditions are evaluated on empty networks.

### Not simulated

- Items, fluids and power moving: entities are always powered, even though in game an unpowered combinator freezes.
- Logistic robots and network contents beyond what a source supplies.
- Rail pathing, blocks and signals between stops.
- Space platforms, mod scripting, and entity types the simulator does not know. Those entities still connect their networks.

## Scenarios

A scenario describes the world around the circuits for one debug run. It is JSON, validated with Zod (`src/core/sim/scenario.ts`). A blueprint can have several scenarios, for example "normal load" and "station starved", and one of them is active.

```ts
interface Scenario {
  version: 1
  id: string
  name: string                 // 1–100 characters
  description?: string
  seed: number                 // for the selector combinator's random mode
  end?: number                 // optional last tick; Run stops there
  surface?: { dayLength: number; dayTick: number }  // the day, for the selector's time mode; dayTick at tick 0 (default 0)
  slots?: Slot[]               // only in the shared scenario library (§ Scenario library)
  from?: string                // the shared scenario it was applied from
  sources: Source[]            // values of readings over time
  injections: Injection[]      // signals put on a network as if from an extra constant combinator
  overrides: Override[]        // values set by hand and saved (§ Overrides)
  trains: TrainDef[]
  arrivals: Arrival[]
  entrySignals: { stop: EntityRef; signal: EntityRef | null }[]  // replaces a stop's guessed entry signal; null for none
}

type EntityRef = { entity: number } | { slot: string }   // entity_number, or a slot when shared
type NetworkRef = { entity: EntityRef; connector: number } // the network through this connector

interface Source { target: EntityRef; reading: ReadingKind; track: Track }
interface Injection { network: NetworkRef; track: Track }
interface Override {           // from `tick` on, until a later event for the same target clears it (signals: null)
  tick: number
  target:
    | { entity: EntityRef; reading: ReadingKind }
    | { network: NetworkRef }
    | { leave: number }        // a click on Leave for this train id (§ Trains); signals must be null
  signals: SignalValue[] | null
}

type SignalAt = {
  signal: SignalId | 'anything' | 'everything'
  at:
    | { network: NetworkRef }
    | { entity: EntityRef; side: 'input' | 'output'; wires: 'red' | 'green' | 'both' }
}

type SimCondition =   // shared with breakpoints (§ Breakpoints)
  | { kind: 'compare'; left: SignalAt; op: '<' | '>' | '=' | '≠' | '≤' | '≥'; right: number | SignalAt }
  | { kind: 'state'; entity: EntityRef; state: EntityStateKind; to?: boolean }  // the field is truthy, or equals `to`
  | { kind: 'all' | 'any'; of: SimCondition[] }

type Track =
  | { kind: 'constant'; signals: SignalValue[] }
  | { kind: 'keyframes'; frames: { tick: number; signals: SignalValue[] }[]; interpolate: 'hold' | 'linear' }
  | { kind: 'periodic'; period: number; frames: { tick: number; signals: SignalValue[] }[] } // ticks within the period
  | { kind: 'pulse'; ticks: number[]; signals: SignalValue[] }
  | { kind: 'rate'; start: SignalValue[]; perTick: SignalValue[]; while?: SimCondition; min?: number; max?: number }
```

- A `rate` track starts at `start` in tick 1, then changes by `perTick` on every tick while its optional `while` condition holds, each signal clamped to `min`/`max`. The condition can refer to entity state, for example "while inserter 12 is enabled". This lets a buffer chest fill or drain in response to the circuit, without simulating items.
  - The condition reads the previous tick's state, so a reading and the state it depends on never form a loop within one tick. A buffer therefore reacts one tick late, as in the game: a chest filling by 10 per tick while an inserter is enabled below 50 stops at 60.
- `keyframes` output nothing before the first frame, then hold each frame until the next. Values that `linear` interpolation produces are rounded toward zero.
- `periodic` uses the tick modulo `period`: the last frame at or before it, wrapping to the period's last frame before the first one. Frames at or after `period` are ignored.
- `pulse` outputs its signals only on the listed ticks.
- **Binding** (`bindScenario`) resolves references against the compiled graph. A part that names a slot (outside the shared library), an entity that is not simulated, a reading the entity does not have, or a connector on no network is **unbound**: it is listed and skipped. Readings of simulated entities that no source feeds (and that are not computed) are listed as "no source".
- Imported scenarios are untrusted: every list is limited (10,000 sources, frames and so on; 1,000 trains), and every value is checked (`int32` counts, non-negative ticks).
- A network is named by an anchor connector, never by a network number. Network numbers change when wires change, and the anchor survives that.

### Overrides

While paused or running, the user can **set a reading's value** on any entity that has a reading, or **inject** signals on any network (Inspector → Debug section, or the canvas probe).

- An override is recorded as an event in the session's **manual track**, at the next tick: set while paused after tick *t*, it applies from tick *t + 1*, as any value set between ticks does (§ Tick model). A reading's override replaces the value of its sources from that tick on, until it is cleared, and the sources take over again. An injection adds its signals to the network until cleared.
- Stepping back past an override removes it from the replay, just as a debugger forgets a value set after the point you rewind to. The removed override is kept on a redo list until the next new tick runs.
  - Built as: replays to a tick only use the events up to it, so stepping back needs no removal, and seeking forward again within the history replays with the override (the redo). Running a new tick from a point before an override drops it, and so does Reset.
  - Setting a value at a past tick starts a new branch there, as running on from it does: the history, log lines and series points after it are dropped, since they ran without the value (2026-11-30).
  - Save to scenario takes the manual track the window last showed, and only those events leave the worker's track; a value set meanwhile stays there.
- **Save to scenario** adds the manual track to the active scenario's `overrides` (a new scenario when none is active) and empties the manual track. A reset then replays them exactly. Changed from "keyframes of the active scenario" (2026-11-30): sources of one reading add up and keyframes hold their last value, so keyframes cannot say "replace the sources until cleared".
- Built: **Set value…** (a reading of the probed entity) and **Inject…** (the network on one of its connectors) on the Probe section, with the signals of the entity's output filled in. The Scenario section lists the run's manual track. The inspector's Debug section has the same two buttons, which open the form in the Debug tool window.

## Trains

```ts
interface TrainDef {
  id: number            // the train id the stop outputs on its stopped-train signal
  name?: string
  cargo: SignalValue[]  // items and fluids, with quality; what read_from_train outputs
  capacity?: number     // total cargo when full, for the `full` leave condition
}

interface Arrival {
  train: number
  station: string       // a train stop's station name (rich text kept as written)
  stop?: EntityRef      // optional: one specific stop of that name, which the train goes to even while it is disabled
  tick: number          // when the train sets off toward the stop
  travel: number        // ticks on the way (default 0)
  approach: number      // after waiting for the stop to free up: ticks before it moves into the stop's block (at least 1, default 10)
  entering: number      // "starts entering station": ticks before it stops that it passes the entry signal (default 10)
  leave: LeaveCondition[]    // each with compare_type ('or' by default), joined as the game's wait conditions: AND before OR
  load?: { perTick: SignalValue[]; min?: number; max?: number }  // cargo change while stopped
}

type LeaveCondition =
  | { kind: 'time'; ticks: number }                     // since arrival
  | { kind: 'inactivity'; ticks: number }               // no cargo change for that long
  | { kind: 'full' }                                    // total cargo ≥ the train's capacity; never without one
  | { kind: 'empty' }                                   // no cargo signal above 0
  | { kind: 'item' | 'fluid'; condition: SignalCondition }    // on the train's cargo
  | { kind: 'circuit'; condition: SignalCondition }           // on the signals the stop sends to the train
  | { kind: 'manual' }                                  // a click on Leave in the Debug tool window

// The blueprint's CircuitCondition shape, compared on the given signals
type SignalCondition = { first_signal?: SignalId; comparator?: string; constant?: number; second_signal?: SignalId }
```

How an arrival plays out (`src/core/sim/trains.ts`):

- Each train runs its arrivals in tick order (list order on a tie), one at a time: an arrival starts at its `tick`, or later, once the train has left from the one before. The train remembers the last arrival it started, so an edit that unbinds an earlier arrival does not skip or repeat the next one.
- Train ids are positive 32-bit numbers, since a stop outputs them as a signal.
- At `tick`, the train picks a **destination**: an enabled stop of that station name that has a free slot (`trains count < limit`).
  - With a given `stop`, it goes to that stop even while the stop is disabled, as a schedule that names one stop does; the limit still holds it (decided 2026-12-01).
  - Higher priority wins. Ties go to the stop with the lowest `entity_number`.
  - This is a simplification: the game also weighs path length and blocks. The tool window says so next to the train.
- If no stop qualifies, the train is **held**: "every stop is disabled" when no stop of the station is enabled (never with a given `stop`), else "no free slot". It tries again every tick, and a held train does not count towards any stop. This is the main thing users debug: limits, disabled stops, priorities.
- Once it has a destination, the train counts towards that stop's `read_trains_count` while it is on the way. It arrives `travel` ticks after it set off (in the same tick with 0).
- A stop holds one stopped train. A train arriving while another is stopped waits in front of the stop: it counts (C), but the stop reads only the stopped train (T), never the waiting one. When the stopped train leaves, T is 0 until the waiting train has pulled in: it moves into the block `approach` ticks later and stops `entering` ticks after that (checked in game, 2026-11-30, that it takes at least one tick; the time depends on the track, so the scenario gives it, decided 2026-12-01). Waiting trains pull in in the order they arrived.
- While stopped, `load` changes the cargo every tick after the one it stopped in, each signal clamped to `min`/`max`. The leave conditions are evaluated every tick, from the tick it stops, with the game's precedence (AND before OR). Without conditions they are met at once. Once they are met, the train leaves on the next tick and stops counting, so a train always stays stopped for at least one tick.
  - `time` counts from the tick it stopped, `inactivity` from the last cargo change (or the stop). `item` and `fluid` compare the train's items or fluids; `circuit` compares what the stop sends (`send_to_train`; nothing without it). `manual` holds from a click on **Leave**, which is recorded in the manual track like a value set by hand (an override with target `{ leave: trainId }`), so a replay repeats it and Save to scenario keeps it.
- A stop that becomes disabled, whose limit drops to 0, or that has another free stop of the same name, does not send away trains already heading there; they keep going (checked in game, 2026-11-30).
- **Entry signal** (decided 2026-12-01): the rail signal a train passes as it enters the stop's block. Without rail pathing it cannot be found for sure, so it is guessed and the scenario can choose another or none (`entrySignals`).
  - The guess (verify): the nearest rail or chain signal with the stop's direction, behind the stop along its travel direction and at most 2.5 tiles beside its line. Diagonal stops get none.
  - While a train is in the block, the signal's state reading is red (`red_output_signal` = 1), whatever its circuit says. A free block reads as the circuit leaves it (§ Readings).
  - A train is in the block from `entering` ticks before it stops (at most its travel, so from setting off when the trip is shorter), or, after waiting, from when it moves in (`approach` ticks after the stop frees up), until it leaves. So the signal goes green in the tick the stop's train count drops, and stays green for `approach` ticks while a waiting train moves up. A train waiting in front of the stop is not in the block.
  - The signal reads only while it has `circuit_read_signal` on, and the simulation of trains does not depend on it.
- Events (sets off, held, arrives, leaves) appear on the timeline and can trigger breakpoints. A held train reports `held` when it is first held and when the reason changes, not every tick it retries.
- **Across edits:** trains keep their state through blueprint edits and edits of the active scenario (the same scenario id); switching to another scenario starts them again. A train whose arrival no longer binds after an edit (removed, or no stop of its station left) ends it and is idle. One whose stop was deleted while other stops of the station remain picks again (held) when it was on the way or waiting, and is idle when it had stopped there.
- An arrival is unbound when the scenario defines no train with its id, when no stop has its station name (or the stop it names is not a stop of that name), or when it names a slot outside the shared library.

## Debug session

A session is created when debug mode starts. It holds the compiled graph, the active scenario, the current tick and the history. There is one session per open document, bound to the blueprint it started on (for a book, that item's path). Switching to another item of the book ends the session, after a confirmation in the book tree when it has history. Moving the debugged item within the book keeps the session, which follows it to its new path. A change of game data restarts the session at tick 0, since it compiles with the prototypes it started with. The session also ends when debug mode is left or the document closes. Config (scenarios, breakpoints, watches) stays keyed by the item's path.

### Controls

| Control | Shortcut | Effect |
| --- | --- | --- |
| Run / Pause | F5 / F6 | Run in real time (60 ticks/s) at the chosen speed: ×0.1 to ×64, or "max" (as fast as the worker can go) |
| Step | F10 | One tick forward |
| Step N | Shift+F10 | N ticks forward (N in the toolbar, default 60) |
| Step back | F9 | One tick back (Shift: N ticks) |
| Run to tick | | Run until the given tick, or until a breakpoint hits |
| Reset | Ctrl+F5 | Back to tick 0 with the scenario's start values |

The shortcuts only apply in debug mode and do not collide with the editor's (05 § Tools). They are ignored in text fields and dialogs. F5 also starts debug mode when no session runs, and **Shift+F5** stops debugging (the toolbar's **Stop**).

On Windows, F10 focuses a window's menu bar, even an auto-hidden one, which would swallow Step. The window has no app menu items, so on Windows and Linux it has no menu at all (`removeMenu`); macOS keeps its app menu, where F10 is free (2026-11-30).

### History and step back

- The worker keeps a **keyframe** every 60 ticks, plus one at each edit and scenario change, with the scenario and manual tracks. States are immutable and share what did not change (structural sharing), so a keyframe is the state itself, not a copy. To step back, it restores the nearest keyframe at or before the target and replays forward. This is exact because `step` is deterministic.
- History covers the last 36,000 ticks (10 minutes of game time) by default. It is trimmed from the oldest end once its estimated memory goes over 256 MB, and the timeline shows the oldest tick still kept. The estimate counts only what each keyframe does not share with the one before it, with per-Map and per-entry costs fitted to the measured heap growth (within about 5 % on the benchmark circuits, 2026-11-30).
- Running forward from a tick in the past discards the history after it, like a new branch. Seeking past the latest tick runs on to it.
- The worker runs ticks in slices of at most 8 ms and then yields, so pause and step get through. Real-time speeds pace by the clock (60 ticks/s × speed, catching up at most a quarter second after falling behind); `max` runs slice after slice. It posts at most one frame per 16 ms, with only the networks and entities the renderer subscribed to.
- **Performance target:** 2,000 simulated entities at ≥ 6,000 ticks/s, and 20,000 at ≥ 600 ticks/s, in the worker on the dev machine, for circuits where about 10 % of the entities change each tick. Only changed networks and entities are recomputed each tick (a dirty set), so the cost follows the activity, not the size. The renderer gets at most one state per animation frame.
  - The benchmark (`pnpm bench`, not in CI) uses seeded generated circuits (`src/core/sim/bench/fixtures.ts`: units of a clock, a gate, a multiplier, an Each filter, a memory cell, a lamp and an inserter, with a share of the clocks running), because no corpus blueprint comes near these sizes, plus the corpus station blueprints.
  - Measured 2026-11-30, 10 % busy: 2,000 entities at about 22,000 ticks/s and 20,000 at about 1,500. The worst case, where every entity changes every tick, is about 2,100 and 130 ticks/s: still at least real time, which the benchmark checks. Profiling puts the rest of that cost in the Map-based signal vectors. Typed-array vectors are the next step if real blueprints turn out slow (decided by the user, 2026-11-30).

### Live edits (hot reload)

- Any document edit (05) during a session recompiles the graph from the new layout. The next tick runs with it.
- State (outputs, entity state, selector memory) is kept per `entity_number` **and** prototype `name`. Edits never change an `entity_number` (05 § Export renumbers only on export), but a deleted number can be reused by a new entity (05 gives a new entity the highest number + 1). If the name differs, the entity starts empty, so it never inherits another entity's state. New entities start with empty outputs, and deleted entities drop out. Network values are rebuilt from the kept outputs and the injections, and every entity runs on the next tick.
- Scenario sources keep their values across an edit (a `rate` track goes on from where it was) while the same scenario source still feeds the same entity. Changing the active scenario starts its `rate` tracks again.
- The timeline marks the tick of each edit. Stepping back over an edit shows the history as it ran, but replays from a tick before the edit use the **current** document, and say so ("Replaying with the edited blueprint").
- Undo and redo are edits like any other and hot-reload the same way.
- When the blueprint has entities that a source or arrival names but that no longer exist, those parts are shown as unbound and skipped.

## Breakpoints

A breakpoint pauses the run at the end of the tick on which it hits. All breakpoints that hit on the same tick are reported together. Run, Run to tick, Step and Step N all stop there; moving on the timeline (seek) does not. Breakpoints live in `src/core/sim/breakpoints.ts` and are checked by the debug session after each tick.

```ts
interface Breakpoint {
  id: string
  enabled: boolean
  label?: string
  when: BreakCondition         // OR of AND groups
  hit?: { mode: 'every' | 'nth' | 'from' | 'multiple'; n: number }  // default: every hit
  log?: string                 // tracepoint: log this message and do not pause
}

type BreakCondition =
  | { kind: 'compare'; left: SignalAt; op: '<' | '>' | '=' | '≠' | '≤' | '≥'; right: number | SignalAt }
  | { kind: 'changed'; value: SignalAt }                                   // any change since the last tick
  | { kind: 'crosses'; value: SignalAt; direction: 'up' | 'down' | 'either'; threshold: number }
  | { kind: 'state'; entity: EntityRef; state: EntityStateKind; to?: boolean } // lamp on, enabled, gate open…
  | { kind: 'train'; event: 'sets-off' | 'held' | 'arrives' | 'leaves'; train?: number; station?: string }
  | { kind: 'all' | 'any'; of: BreakCondition[] }

type SignalAt = {
  signal: SignalId | 'anything' | 'everything'
  at:
    | { network: NetworkRef }
    | { entity: EntityRef; side: 'input' | 'output'; wires: 'red' | 'green' | 'both' }
}
```

- `anything` / `everything` in a compare follow the decider combinator's meaning.
- **When a condition hits:** `compare` and `state` hit on every tick they hold. `changed` hits when the value differs from the tick before; with `anything` / `everything` it hits when any signal at the place changed. `crosses` compares the tick before with this one: upwards means before < threshold ≤ after, downwards before > threshold ≥ after, and it needs a specific signal. `all` with no conditions never hits. A condition whose entity or network no longer exists never hits, and the list marks it "target missing". `train` hits on a tick with a matching train event (of that train and station when given); its reason lists the events, as "Train #3 held at Iron Unload: no free slot".
- **Hit counts:** `nth` breaks on the n-th hit only, `from` on every hit from the n-th on, and `multiple` on every n-th hit. The counts are kept in the state (`SimState.bp`), so they reset when the run resets and stepping back rewinds them. A disabled breakpoint keeps counting but never pauses or logs, so switching it off and on does not change the counts a replay finds. Editing a breakpoint's condition changes what replays count from the nearest keyframe on (decided 2026-11-30).
- **Tracepoints:** `log` takes a message with `{signal}` placeholders (rich text signal tags, for example `{[item=iron-plate]}`). Each placeholder becomes that signal's value at the first place the condition reads. Each hit adds a line, with its tick, to the Debug tool window's log. At most 10,000 lines are kept, and the list renders only the rows in view. Lines written after a tick that a new branch replaces (running on from a past tick, or a reset) are dropped. **Clear** empties the list on screen.
- **Pause:** when a breakpoint hits, the tool window shows which ones hit and why ("[item=iron-plate] on red network #4 crossed 1000 upwards: 950 → 1010"). The canvas highlights the entities and networks involved.
- **Creating:** from the Breakpoints section of the tool window, or with right-click on an entity or wire in debug mode ("Break when …"), which fills in the target.
  - Built: **Break when…** in the Probe section opens the form for the probed entity, with its largest output signal (or input signal) and its first state filled in. The form makes one condition on one place: the entity's output, its input (both, red or green), or the network on one of its connectors. It also sets the hit mode, a log message and a label. Rows have an enable toggle, the hit count, Edit and remove.
  - **Not yet:** right-click "Break when …" on the canvas, and `all` / `any` groups in the form (they are valid in the config and shown in the list, but the form cannot edit them). Tracked in #160, #159.
- Breakpoints are kept per blueprint (its document) for the app session, also when debug mode ends. Library entries save them (§ Persistence).

## Watches and the timeline

- A **watch** pins a `SignalAt` (or a whole network or entity side) to the Watches section of the tool window. The section shows each watch's value at the current tick.

  ```ts
  interface Watch { id: string; label?: string; target: SignalAt; color: number }  // color: slot 0–7
  ```

  - A `target` with `anything` / `everything` watches the whole place: the section lists its signals, and the plotted value is how many signals it holds. A target that no longer exists shows "target missing" and plots a gap.
  - At most 8 watches per blueprint, one colour slot each. A new watch takes the lowest free slot, so a watch keeps its colour while others come and go, and colours never repeat (dataviz: categorical hues in fixed order, never cycled).
  - Created with **Watch…** in the Probe section (the probed entity's largest signal on its output, or all its signals when it has none yet), with the same place choices as the breakpoint form. Watches are kept per blueprint for the app session, like breakpoints, and library entries save them (§ Persistence). The inspector's Debug section has the same **Watch…** (and **Break when…**): it opens the Debug tool window with the form (`useDebug.requestForm`).
  - The worker records each watch as change points while the run goes forward, so the plot shows the run as it happened, also after stepping back across an edit. A new watch is filled in by replaying the kept history with the current blueprint. Running on from a past tick drops the points after it, like the history. Points older than the oldest kept tick are dropped with it. Frames carry the new points only (the whole series after a reset, a new branch or a change of watches).
- The **timeline strip** sits below the canvas while debug mode is on (default 160 px, resizable like the side panels):
  - Watched signals are plotted as step lines over the kept history, one row per watch, with a shared tick axis. Each row has its own scale (its smallest and largest value in view, shown at its left edge), so rows are small multiples, and a label gutter names each row with its colour and its value at the current tick, or at the tick under the pointer while hovering.
  - Breakpoint hits (accent triangles), train events (light bars) and edits (muted bars) are marked on the axis; while hovering, the tick label also counts that tick's train events. The current tick is an accent line; the pointer shows a hairline.
  - Clicking or dragging on the plot moves to that tick, using step back or forward. The axis spans the oldest kept tick to the latest (at least 60 ticks).
  - The plot follows the dataviz guidance and the app's theme. The colours are the reference palette's dark steps in their fixed order, validated against the strip's surface `#232220` (adjacent CVD ΔE ≥ 10.1, normal-vision ΔE ≥ 21.1, contrast ≥ 3:1; 2026-11-30). The app has only a dark theme (04 § Theming).
  - The strip's height is saved with the panel layout (`timeline` in `settings.json`, 80 px up to the room above the canvas's 160 px minimum). Drag its top edge, use the arrow keys on it, or double-click it for the default.
- Watches and breakpoints keep their targets across hot reloads, because they use `entity_number`s and anchor connectors.

## Canvas in debug mode

These overlays are on while debug mode is on. Two checkboxes in the Debug tool window switch them off: **active wires**, and **entity state** (lamps, marks and badges). The app has no Overlays menu yet (04 § Overlays). The canvas carries `data-sim-tick`, `data-sim-active-wires` (active wires drawn) and `data-sim-lamps` (lit lamps drawn) for tests.

- **Wires:** wires carrying signals are drawn brighter and thicker; empty ones are dimmed.
- **Probe:** hovering an entity shows its red input, green input and output signals as icon rows, and its state ("enabled", "lit", the recipe…). Clicking an entity (a selection of one) pins it to the Probe section of the Debug tool window. Hovering a red or green wire off any entity (within 4 px of its drawn curve, `Scene.hitWire`) shows its network in a tooltip: colour, display id and signals (`useDebug.setHoverWire` maps the wire through `compiled.wireNets`, and frames then carry that network, subscribed by its anchor connector).
- **Entity state:** lamps lit in their colour, enabled/disabled marks on entities with conditions (a green or red dot at the top right), output badges (the signal with the largest absolute value, its count shortened to 1.2k / 3.4M, and "+N" for the rest; from 24 px/tile, at most 400), and under each stop with a stopped train a badge with the train's id and its largest cargo signal ("#3 [item=iron-plate] 4k +1"). Badges show on every entity with an output, readings included, not only combinators.
- Hits and breakpoint targets get a highlight, in the colours of 04 § Theming.

The canvas stays fully interactive. Edits made in debug mode hot-reload (§ Live edits).

## UI

- **Debug tool window** (right stripe, after Agent; `tab-debug`; `PANEL_TOOLS.right` gains `debug`). Its sections:
  - Toolbar: the controls above, the tick, the speed, and the pause reason.
  - Scenario: the active scenario, a picker, and an editor for sources, injections, trains and arrivals, and each stop's entry signal (the guess marked "nearest", another rail signal, or none).
    - Built: the picker ("None: circuits only" or one of the blueprint's scenarios) with New, Duplicate and Delete; name, description, seed and end tick, saved when a field is left; the sources and injections, each with Edit and remove, the saved overrides with remove (they are edited by setting values again), and "target missing" for unbound parts; the manual track with **Save to scenario**. **Add source…** on the probe opens the source form (a reading of the entity and a track); **Edit** opens the same form, and injections use it with a network instead of a reading.
    - The track form covers every kind: a signal list (constant), frames with their ticks (keyframes, hold or linear; repeating, with a period), a tick list (pulses), and start, per tick, min, max and a "while entity N's state" condition (rate). A `while` the form cannot show (a compare or a group) is kept as it is. Without game data, signals are typed as picker keys (`iron-plate`, `virtual/signal-A`, `fluid/water`).
    - Renaming a scenario or changing its description does not restart its rate tracks; any other change of the active scenario does. A form stays bound to the scenario and the row it was opened on: changing the active scenario closes it, and a row removed meanwhile is not overwritten.
    - Built: trains (id, name, cargo, capacity) and arrivals (train, station from the blueprint's stops or typed, one stop or any, tick, travel, pull-in time, leave conditions joined with and/or, cargo change while stopped), each with Edit and remove. A new train id carries its arrivals with it.
    - Scenarios are kept per blueprint (its document) until the app closes. Library entries save them (§ Persistence).
  - Trains (when the scenario has any): each train's id and name, what it does ("on the way to Iron Unload", "held for Iron Unload: no free slot", "stopped at Iron Unload since tick 1,200"), its cargo, and **Leave** for a stopped train with a `manual` condition. Clicking a train selects its stop. The tick's train events are listed below, with the note that destinations are simplified (§ Trains). **Break on…** opens the breakpoint form on a train event.
  - Breakpoints
  - Watches
  - Probe
  - Log
  - Not simulated: entities without a model, and readings without a source.
- **Entering debug mode:** opening the Debug tool window, or **Debug** in the toolbar (F5 when no session runs). Leaving debug mode ends the session; the scenario config stays.
- **Inspector:** in debug mode the inspector gains a **Debug** section for the selected entity. It shows its live signals, lets the user set reading overrides, and adds a breakpoint or watch on it. Built: the live signals, and **Break when…**, **Watch…**, **Set value…** (entities with a reading) and **Inject…**, which open their form in the Debug tool window (`useDebug.requestForm`).
- **What frames carry:** the entities in view (when at most 2,000 are), the hovered and selected ones, and the probe. The canvas changes its subscription 120 ms after the camera stops. Frames also list the networks that carry signals, and `compiled` maps each wire to its network, so the wire overlay covers every network. Frames carry every train and the tick's train events; `compiled` lists the stops with their station names.

## Persistence

```
userData/library/
  entries/<id>.sim.json       { version: 2, config: { scenarios: Scenario[], active: id | null, breakpoints: Breakpoint[], watches: Watch[] } }
  scenarios/index.json        the shared scenario library: { version: 1, entries: { id, title, description?, slots: label[], createdAt, updatedAt }[] }
  scenarios/<id>.json         one shared Scenario (with slots)
```

- `<id>.sim.json` belongs to a library entry and follows 08 § Storage: atomic writes, Zod on read (`readSimFile` in `src/core/sim/sim-file.ts`), at most 8 MB, and a broken file is reported, never fatal. The Scenario section says it could not be read and why, and the next change replaces it.
  - A document is one blueprint (08 § Folders and books), so the file holds one config, and the debug store keeps one per document. Version 1 files, from when documents were books, held a config per book path (`""` for a lone blueprint, `"0/2"` for nested items). Reading one takes the `""` config (or an empty one); converting an old book entry gives each new entry its own (`readBookSimFile`). The next write saves version 2.
  - The file is written 500 ms after the last change to a library document's scenarios, breakpoints or watches, and when Save to library first creates the entry (decided 2026-11-30, gap F: config changes are not undo steps and do not make the document dirty, so writing only on Save would lose them). Deleting the entry deletes the file. Opening the entry restores the config.
  - Up to 100 scenarios, 500 breakpoints and 8 watches per blueprint.
- A document that is not in the library keeps its scenarios for the session only. The Scenario section says "Save to the library to keep scenarios, breakpoints and watches".
- Scenario edits are not steps in the document's undo history (05). They are config, not blueprint content.
- **Export/import:** a scenario can be exported to a `.fbe-scenario.json` file and imported from one, through main's save and open dialogs (**Export…** and **Import…** in the Scenario section). The file is the scenario's JSON. Imported JSON is untrusted and validated with the scenario schema; size limit 8 MB, checked in main before reading. An imported scenario whose id is already in the list gets a new id, and becomes the active scenario.

### Scenario library

- **Save to scenario library** copies a blueprint's scenario into `scenarios/`. Every `{ entity }` reference becomes a **slot**:

  ```ts
  interface Slot {
    id: string
    label: string                    // "Iron Unload stop", "Buffer chest"
    match: { station?: string; name?: string; type?: string }
  }
  ```

  Train stops get `station` set to their station name. Other entities get their prototype `name` and `type`. The user can rename slots before saving.
  - Built: **Share…** in the Scenario section opens the slot list with each slot's label (a stop's station name without tags plus "stop", else the prototype name, numbered when repeated, with the name cut short so the label fits in 100 characters) and its match. Every `{ entity }` reference anywhere in the scenario (sources, injections, overrides, conditions, arrival stops, entry signals) becomes a slot (`toShared` in `src/core/sim/shared.ts`).
- **Apply to blueprint** (from the Library tool window's **Scenarios** list, which has the same folders and search as 08, or from the Debug tool window's scenario picker) binds the slots:
  1. Stops are matched by station name: exact first, then case-insensitive with rich text tags stripped.
  2. Other slots are matched by `name`, then `type`, only when exactly one unbound entity fits.
  3. A **mapping dialog** shows every slot with its match. The user confirms, picks an entity on the canvas or in a list, or leaves the slot unbound. Unbound slots are skipped with a warning.
  - An entity is bound to at most one slot. Stops are matched before other slots, and exact station names before loose ones.
  - Built: the Library tool window lists shared scenarios below the blueprint tree, with search (title, description and slot labels) and Apply and Delete. Apply opens the mapping dialog for the blueprint shown in the active document; each slot has a list of entities (stops for a station slot, else entities of its name or type first), with the default match chosen. A slot's list leaves out entities other slots have, and Apply refuses a mapping that binds one entity twice. If the scenario library cannot be read, the list says so with Retry; a missing or unparsable `index.json` is an empty library, and other read failures are never replaced by an empty one. Delete writes the index before it removes the file. The Debug tool window's scenario picker lists the shared scenarios too, under "Apply a shared scenario": choosing one opens the same mapping dialog in the Scenario section, and the applied copy becomes the active scenario. **Not yet:** folders for shared scenarios, and picking an entity on the canvas (decided 2026-12-01 to ship the list first).
- The result is an ordinary bound scenario in the blueprint's config, with `from: <shared id>` noted, added as the active scenario. Changing the shared scenario later does not change bound copies. An arrival whose stop slot binds to a stop takes that stop's station name, since a loose match can differ in case or tags.
- Arrivals name stations, not stops. So a train timeline applies to any blueprint with stops of those names, and only the stops chosen explicitly (`stop`) need slots.

## Agent access

Additions to 07's tools. Simulation results are derived from the blueprint, so they follow the same rules as the other read tools. The agent never controls the user's session.

| Tool | Kind | Effect |
| --- | --- | --- |
| `sim_get_config` | read | The blueprint's scenarios, breakpoints and watches |
| `sim_run({ scenario \| scenario_id, ticks, watches?, breakpoints?, overrides?, draft? })` | read | Runs a **separate headless session** in the worker, starting at tick 0, for at most 36,000 ticks, on the document or, with `draft: true`, on the open proposal's draft (07 § Draft reads). Returns the watch series as change points, the breakpoint hits, the train events, any entities not simulated and the final tick. Each list is capped at 2,000 entries (`truncated`). It must finish within the 30 s tool timeout (07), or it fails with `timeout`. |
| `sim_get_session` | read | The user's session, if one is running: tick, pause reason, breakpoint hits, and the values of the watched and probed targets |
| `propose_scenario(scenario, summary)` | write | A proposal to add or replace a scenario in the blueprint's config. The user accepts it like an edit proposal (07 § Proposal review) |
| `propose_breakpoints(breakpoints, watches?, summary)` | write | A proposal to add breakpoints and watches |

Accepting a scenario or breakpoint proposal changes the config, not the document, and adds no undo step.

Built (step 11):

- `sim_run` takes `scenario` (a whole scenario, validated like an imported one) or `scenario_id` (one of the blueprint's), not both; none runs without a scenario, and `overrides` alone run on a blank one. Watches are `{ id, label?, target }` (at most 32; no colour), breakpoints use the saved form (at most 32), overrides at most 1,000. `ticks` is 1–36,000.
- The run is `runHeadless` (`src/core/sim/headless.ts`): a `DebugSession` that keeps no keyframes after tick 0 and runs one tick at a time, so a pausing breakpoint is recorded (`{ id, tick, reason }`) and the run goes on; tracepoints add `{ id, tick, log }`. Watches come back as `{ id, label?, points: [tick, value][] }`, change points only. Train events are the session's `TrainEvent`s. It runs in a worker of its own per call (`src/renderer/sim/headless-run.ts`), not the debug sessions' worker, so it never holds up the user's session; the worker checks a 25 s deadline every 256 ticks and is ended if it has not answered 2 s after that. Either way the tool fails with `timeout`.
- The result: `{ final_tick, watches, hits, train_events, not_simulated, unbound, truncated? }`.
- `sim_get_config` → `{ scenarios, active, breakpoints, watches }`, the saved config of the document's blueprint.
- **Config proposals** (`propose_scenario({ scenario, summary })`, `propose_breakpoints({ breakpoints, watches?, summary })`, both write tools) are kept apart from edit proposals (`store/config-proposals.ts`): one per document, a new one replaces it (the result says `replaced`). They show as a card below the edit proposal card in the Agent tab (`ConfigProposalCard`: the title, the summary, each breakpoint's condition and each watch, Accept and Reject). The scenario is validated when proposed. By id, a proposed scenario, breakpoint or watch replaces the one it names and is otherwise added at the end (`mergeScenario`, `mergeBreakpoints`, `mergeWatches` in `src/core/sim/config-merge.ts`); a new watch takes a free colour, a replaced one keeps its colour, and more than 8 watches is refused when proposed and again on Accept. Accepting a scenario does not make it active. Accept and Reject leave a note for the next prompt, like edit proposals (07 § Proposal review). Test ids: `config-proposal` (`data-kind`), `config-proposal-item`, `config-proposal-accept`, `config-proposal-reject`.
- `sim_get_session` → `null`, or the user's session of the document: `{ error?, tick, head, running, pause?, hits?, watches (id, label, value, values?), probe? (entity, red, green, output, state) }`, from the last frame the worker sent.

## Implementation layout

- `src/core/circuit/settings.ts`: reading circuit settings from blueprint JSON, shared with the circuit report (06 § 5)
- `src/core/sim/`:
  - `types.ts`, `signals.ts` (the signal table and vectors), `int32.ts` (wrapping arithmetic and comparators), `rng.ts` (the seeded PRNG)
  - `graph.ts`: compiling the layout into connectors, networks, entity models and the dirty set
  - `parse.ts`: combinator settings into the logic `step` runs
  - `combinators.ts` and `entities.ts`: the semantics
  - `readings.ts`: reading kinds, which readings an entity has, and how a source becomes output
  - `conditions.ts`: `EntityRef`, `NetworkRef`, `SignalAt` and `SimCondition`
  - `scenario.ts`: the Zod schema, binding, tracks and train logic
  - `breakpoints.ts`
  - `history.ts`: keyframes, trimming and the size estimate
  - `reload.ts`: carrying a state to a new compile (hot reload)
  - `session.ts`: the state and the step loop
  - `debugger.ts`: the debug session (`DebugSession`): step, step back, seek, reset, edits and scenario changes
  - `bench/fixtures.ts`: the seeded benchmark circuits
  - `test-circuits.ts`: builders for small circuit blueprints in tests
  - `shared.ts`: slots and binding
- `src/renderer/sim/`: the worker (`sim.worker.ts`, its logic in `host.ts`: sessions, the run loop and frames), the message types (`protocol.ts`) and its client (`client.ts`), as `src/renderer/analysis/`. `store/debug.ts` holds the session UI state, `panels/DebugPanel.tsx` the tool window, `components/Timeline.tsx` the timeline strip, and `src/renderer/canvas/` the overlays.
- `src/main/library/`: storage for the `sim.json` files and the scenario library, reached through the existing `LibraryCall` channel with new call names (08).

## Testing

- **Golden tests per rule:** every combinator mode, each of Each/Anything/Everything, wrapping, operand network selection and the tick delay, each written as `(inputs, settings) → output` with the builders in `src/core/sim/test-circuits.ts`. Rules marked (verify) get their expected values from the in-game checks, and their test names say "(verify)" until then.
- **Corpus circuits:** blueprints from `tests/corpus/` that have circuits (clocks, latches, SR flip-flops, train limit controllers), each with a scenario and an expected trace. Add new real-world circuit blueprints with a round-trip test, as 02 requires.
- **Determinism:** run N ticks; then step back to random ticks and replay. Every state must equal the first run's.
- **Hot reload:** edit mid-run and check that the kept state is unchanged and new entities start empty.
- **Trains:** limits, disabled stops, priorities, held trains, waiting at a busy stop, and each leave condition.
- **Shared scenarios:** saving makes slots, applying matches them, and the mapping dialog handles ambiguous and missing matches.
- **E2E:** enter debug mode on a clock blueprint, step, hit a crossing breakpoint, step back, set a chest override, and check the probe and the timeline. A fake agent test covers `sim_run`.
- **Benchmark** (not in CI): the performance target in § History and step back.

## Build order

Each step is one PR:

1. Graph compile and combinator semantics, with golden tests.
2. Split in two PRs:
   - 2a. Entity conditions and state.
   - 2b. Readings, the scenario schema and constant sources.
3. Session, history and step back in the worker.
4. Debug tool window controls, plus the probe and wire overlays.
5. Breakpoints and the log.
6. Watches and the timeline strip.
7. Scenario editor, sources, injections and overrides.
8. Trains and stops.
9. Persistence with library entries, and export/import.
10. The shared scenario library and binding.
11. Agent tools.

## Open questions

- The **(verify)** points above, which need in-game checks by the user. Tracked in #167.
- Whether the game's RNG for the selector combinator's random mode can be matched. Today it is out of scope.
- Unpowered entities: should a scenario be able to switch an entity's power off (it freezes in game)? Not in v1.
