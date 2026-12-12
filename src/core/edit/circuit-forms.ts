/**
 * Which circuit settings each prototype type has, for the inspector's circuit
 * network section (docs/spec/05-editing.md § Inspector editing). Transcribed
 * from the `*BlueprintControlBehavior` concepts of Factorio 2.1's
 * `runtime-api.json`, which name each `control_behavior` key and its default.
 * Combinators and display panels have their own forms. Enum settings (read
 * modes) are `ModeSpec`s: their numbers are the `defines.control_behavior.*`
 * values, which `runtime-api.json` lists in its `order` field.
 */

/** A circuit condition field of `control_behavior` (`CircuitCondition`). */
export interface ConditionField {
  key: string
  label: string
}

/** Conditions switched on by one flag (none: always active, as on speakers). */
export interface ConditionSpec {
  flag?: string
  label: string
  fields: readonly ConditionField[]
}

/** A signal setting that goes with a switch, e.g. the stopped-train signal. */
export interface SignalSpec {
  key: string
  label: string
  /** Key of the prototype's default signal (`EntityStats.defaultSignals`); default `key`. */
  default?: string
}

/** One value of an enum setting, with the signals it uses. */
export interface ModeOption {
  value: number
  label: string
  signals?: readonly SignalSpec[]
}

/** An enum setting (a `defines.control_behavior.*` number), e.g. a read mode. */
export interface ModeSpec {
  key: string
  label: string
  /** The value when the key is absent. */
  default: number
  options: readonly ModeOption[]
  /** The API marks the key as always written, so the default is written too. */
  always?: boolean
}

/** A boolean setting, with the signals and the mode it uses while on. */
export interface ToggleSpec {
  flag: string
  label: string
  /** The value when the key is absent. */
  default?: boolean
  signals?: readonly SignalSpec[]
  mode?: ModeSpec
}

export interface CircuitFormSpec {
  conditions: readonly ConditionSpec[]
  toggles: readonly ToggleSpec[]
  /** Enum settings of their own, shown before the toggles. */
  modes?: readonly ModeSpec[]
}

/** The value of an enum setting (its default when absent or not one of its options). */
export function modeValue(spec: ModeSpec, value: unknown): number {
  return spec.options.some((o) => o.value === value) ? (value as number) : spec.default
}

/** The key's new value for `value`: removed at the default, unless always written. */
export function modeKeyValue(spec: ModeSpec, value: number): number | undefined {
  return value === spec.default && !spec.always ? undefined : value
}

const ENABLE: ConditionSpec = {
  flag: 'circuit_enabled',
  label: 'Enable/disable',
  fields: [{ key: 'circuit_condition', label: 'Enabled when' }]
}

const LOGISTIC: ConditionSpec = {
  flag: 'connect_to_logistic_network',
  label: 'Connect to logistic network',
  fields: [{ key: 'logistic_condition', label: 'Enabled when' }]
}

const toggle = (
  flag: string,
  label: string,
  signals?: readonly SignalSpec[],
  fallback?: boolean,
  mode?: ModeSpec
): ToggleSpec => ({
  flag,
  label,
  ...(fallback === undefined ? {} : { default: fallback }),
  ...(signals ? { signals } : {}),
  ...(mode ? { mode } : {})
})

const signal = (key: string, label = 'Signal', fallback?: string): SignalSpec => ({
  key,
  label,
  ...(fallback ? { default: fallback } : {})
})

/** The generic on/off settings (enable/disable, logistic condition) plus `toggles`. */
const onOff = (...toggles: ToggleSpec[]): CircuitFormSpec => ({
  conditions: [ENABLE, LOGISTIC],
  toggles
})

const readContents = (fallback: boolean): ToggleSpec =>
  toggle('read_contents', 'Read contents', undefined, fallback)
const readEmptySlots = toggle('read_empty_slots', 'Read empty slots', [
  signal('empty_slots_signal')
])
const setRequests = toggle('set_requests', 'Set requests')

const container: CircuitFormSpec = { conditions: [], toggles: [readContents(true), readEmptySlots] }

const readFuel = toggle('read_fuel', 'Read fuel')
const readAmmo = toggle('read_ammo', 'Read ammo')
const setFilters = toggle('circuit_set_filters', 'Set filters')
const readRecipeFinished = toggle('read_recipe_finished', 'Read recipe finished', [
  signal('recipe_finished_signal')
])
const readWorking = toggle('read_working', 'Read working', [signal('working_signal')])

const turret: CircuitFormSpec = {
  conditions: [
    ENABLE,
    LOGISTIC,
    {
      flag: 'set_ignore_unlisted_targets',
      label: 'Ignore unlisted targets',
      fields: [{ key: 'ignore_unlisted_targets_condition', label: 'Ignores when' }]
    }
  ],
  toggles: [toggle('set_priority_list', 'Set target priorities'), readAmmo]
}

const splitter: CircuitFormSpec = {
  conditions: (['input', 'output'] as const).map((side) => ({
    flag: `set_${side}_side`,
    label: `Set ${side} side`,
    fields: [
      { key: `${side}_left_condition`, label: 'Left when' },
      { key: `${side}_right_condition`, label: 'Right when' }
    ]
  })),
  toggles: [toggle('set_filter', 'Set filter')]
}

const railSignalStates = [
  signal('red_output_signal', 'Red'),
  signal('orange_output_signal', 'Yellow'),
  signal('green_output_signal', 'Green')
]

const railSignal = (states: readonly SignalSpec[]): CircuitFormSpec => ({
  conditions: [
    {
      flag: 'circuit_close_signal',
      label: 'Close signal',
      fields: [{ key: 'circuit_condition', label: 'Closed when' }]
    }
  ],
  toggles: [toggle('circuit_read_signal', 'Read signal state', states)]
})

const loader = onOff(setFilters, toggle('circuit_read_transfers', 'Read transfers'))

const option = (value: number, label: string, signals?: readonly SignalSpec[]): ModeOption => ({
  value,
  label,
  ...(signals ? { signals } : {})
})

/** `defines.control_behavior.inserter.hand_read_mode`: hold 0, pulse 1. */
const handReadMode: ModeSpec = {
  key: 'circuit_hand_read_mode',
  label: 'Mode',
  default: 1,
  options: [option(1, 'Pulse'), option(0, 'Hold')]
}

/** `defines.control_behavior.transport_belt.content_read_mode`: pulse 0, hold 1, entire belt hold 2. */
const beltReadMode: ModeSpec = {
  key: 'circuit_contents_read_mode',
  label: 'Mode',
  default: 0,
  always: true,
  options: [option(0, 'Pulse'), option(1, 'Hold'), option(2, 'Hold (entire belt)')]
}

/** `defines.control_behavior.lamp.color_mode`: colour mapping 0, components 1, packed RGB 2. */
const lampColorMode: ModeSpec = {
  key: 'color_mode',
  label: 'Colour mode',
  default: 0,
  options: [
    option(0, 'Colour mapping'),
    option(1, 'Components (RGB)', [
      signal('red_signal', 'Red'),
      signal('green_signal', 'Green'),
      signal('blue_signal', 'Blue')
    ]),
    option(2, 'Packed RGB', [signal('rgb_signal', 'RGB')])
  ]
}

/** `defines.control_behavior.mining_drill.resource_read_mode`: this miner 0, entire patch 1. */
const resourceReadMode: ModeSpec = {
  key: 'circuit_resource_read_mode',
  label: 'Mode',
  default: 0,
  always: true,
  options: [option(0, 'This miner'), option(1, 'Entire patch')]
}

/** `defines.control_behavior.roboport.read_items_mode`: none 0, logistics 1, missing requests 2. */
const roboportItemsMode: ModeSpec = {
  key: 'read_items_mode',
  label: 'Read items',
  default: 1,
  options: [
    option(0, 'None'),
    option(1, 'Logistic network contents'),
    option(2, 'Missing requests')
  ]
}

/** `defines.control_behavior.rocket_silo.read_mode`: none 0, logistic inventory 1, orbital requests 2. */
const siloItemsMode: ModeSpec = {
  key: 'read_items_mode',
  label: 'Read items',
  default: 1,
  options: [option(0, 'None'), option(1, 'Logistic inventory'), option(2, 'Orbital requests')]
}

/** `defines.control_behavior.single_fluid_box.exclusive_mode`: none 0, send contents 1, segment 2. */
const fluidBoxMode: ModeSpec = {
  key: 'circuit_mode_of_operation',
  label: 'Read contents',
  default: 1,
  options: [option(0, 'None'), option(1, 'This tank'), option(2, 'Whole fluid segment')]
}

/** `defines.control_behavior.radar.mode`: surface 0, universe 1 (on the channel signal). */
const radarMode: ModeSpec = {
  key: 'mode',
  label: 'Share signals',
  default: 0,
  options: [
    option(0, 'This surface'),
    option(1, 'All surfaces', [signal('universe_channel', 'Channel')])
  ]
}

const FORMS: Readonly<Record<string, CircuitFormSpec>> = {
  inserter: onOff(
    setFilters,
    toggle('circuit_read_hand_contents', 'Read hand contents', undefined, undefined, handReadMode),
    toggle('circuit_set_stack_size', 'Set stack size', [
      signal('stack_control_input_signal', 'Stack size')
    ])
  ),
  'transport-belt': onOff(
    toggle('circuit_read_hand_contents', 'Read belt contents', undefined, undefined, beltReadMode)
  ),
  splitter,
  'lane-splitter': splitter,
  loader,
  'loader-1x1': loader,
  lamp: onOff(toggle('use_colors', 'Use colours', undefined, undefined, lampColorMode)),
  pump: onOff(toggle('set_filter', 'Set filter')),
  'offshore-pump': onOff(),
  'power-switch': onOff(),
  'mining-drill': onOff(
    toggle('circuit_read_resources', 'Read resources', undefined, undefined, resourceReadMode)
  ),
  'train-stop': onOff(
    toggle('send_to_train', 'Send to train', undefined, true),
    toggle('read_from_train', 'Read train contents'),
    toggle('read_stopped_train', 'Read stopped train', [signal('train_stopped_signal')]),
    toggle('set_trains_limit', 'Set train limit', [signal('trains_limit_signal')]),
    toggle('read_trains_count', 'Read trains count', [signal('trains_count_signal')]),
    toggle('set_priority', 'Set priority', [signal('priority_signal')])
  ),
  'assembling-machine': onOff(
    toggle('set_recipe', 'Set recipe'),
    readContents(false),
    toggle('read_ingredients', 'Read ingredients'),
    readRecipeFinished,
    readWorking
  ),
  furnace: onOff(readContents(false), readRecipeFinished, readWorking),
  boiler: onOff(readFuel),
  'agricultural-tower': {
    conditions: [
      ENABLE,
      LOGISTIC,
      {
        flag: 'enable_harvesting_condition',
        label: 'Harvesting condition',
        fields: [{ key: 'harvesting_condition', label: 'Harvests when' }]
      },
      {
        flag: 'enable_planting_condition',
        label: 'Planting condition',
        fields: [{ key: 'planting_condition', label: 'Plants when' }]
      }
    ],
    toggles: [readContents(false)]
  },
  'asteroid-collector': onOff(
    setFilters,
    toggle('circuit_read_contents', 'Read contents'),
    toggle('include_hands', 'Include hands')
  ),
  'ammo-turret': turret,
  'electric-turret': turret,
  'fluid-turret': turret,
  'artillery-turret': onOff(readAmmo),
  container,
  'infinity-container': container,
  'proxy-container': container,
  'logistic-container': {
    conditions: [
      {
        flag: 'circuit_condition_enabled',
        label: 'Enable/disable',
        fields: [{ key: 'circuit_condition', label: 'Enabled when' }]
      }
    ],
    toggles: [readContents(true), setRequests, readEmptySlots]
  },
  'cargo-landing-pad': {
    conditions: [],
    toggles: [readContents(true), setRequests, readEmptySlots]
  },
  'space-platform-hub': {
    conditions: [],
    toggles: [
      readContents(true),
      setRequests,
      toggle('send_to_platform', 'Send to platform', undefined, true),
      toggle('read_moving_from', 'Read moving from'),
      toggle('read_moving_to', 'Read moving to'),
      toggle('read_speed', 'Read speed', [signal('speed_signal')]),
      toggle('read_damage_taken', 'Read damage taken', [signal('damage_taken_signal')]),
      readEmptySlots
    ]
  },
  accumulator: {
    conditions: [],
    toggles: [toggle('read_charge', 'Read charge', [signal('output_signal')], true)]
  },
  'storage-tank': {
    conditions: [],
    modes: [fluidBoxMode],
    toggles: [
      toggle('read_temperature', 'Read temperature', [
        signal('temperature_signal', 'Signal', 'fluid_temperature_signal')
      ])
    ]
  },
  'heat-pipe': {
    conditions: [],
    toggles: [toggle('read_temperature', 'Read temperature', [signal('temperature_signal')])]
  },
  reactor: {
    conditions: [],
    toggles: [
      readFuel,
      toggle('read_temperature', 'Read temperature', [signal('temperature_signal')])
    ]
  },
  'rail-signal': railSignal(railSignalStates),
  'rail-chain-signal': railSignal([...railSignalStates, signal('blue_output_signal', 'Blue')]),
  wall: {
    conditions: [
      {
        flag: 'circuit_open_gate',
        label: 'Open gate',
        fields: [{ key: 'circuit_condition', label: 'Opens when' }]
      }
    ],
    toggles: [toggle('circuit_read_sensor', 'Read sensor', [signal('output_signal')])]
  },
  roboport: {
    conditions: [],
    modes: [roboportItemsMode],
    toggles: [
      toggle('read_robot_stats', 'Read robot statistics', [
        signal('available_logistic_output_signal', 'Available logistic'),
        signal('total_logistic_output_signal', 'Total logistic'),
        signal('available_construction_output_signal', 'Available construction'),
        signal('total_construction_output_signal', 'Total construction'),
        signal('roboport_count_output_signal', 'Roboports')
      ])
    ]
  },
  'rocket-silo': {
    conditions: [],
    modes: [siloItemsMode],
    toggles: [toggle('read_launched', 'Read launched rockets', [signal('launched_signal')])]
  },
  lab: {
    conditions: [],
    toggles: [
      readContents(false),
      toggle('read_research_cost', 'Read research cost'),
      toggle('set_research', 'Set research'),
      toggle('read_technology_level', 'Read technology level', [signal('technology_level_signal')])
    ]
  },
  radar: { conditions: [], modes: [radarMode], toggles: [] },
  'programmable-speaker': {
    conditions: [
      { label: 'Condition', fields: [{ key: 'circuit_condition', label: 'Plays when' }] }
    ],
    toggles: []
  }
}

/** The circuit settings of a prototype type, or undefined when it has none (or its own form). */
export function circuitForm(type: string | undefined): CircuitFormSpec | undefined {
  return type !== undefined && Object.hasOwn(FORMS, type) ? FORMS[type] : undefined
}
