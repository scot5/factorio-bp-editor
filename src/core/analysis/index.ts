import { layoutBlueprint, type Blueprint } from '../model'
import { dbPrototypeLookup, fallbackPrototypeLookup, type PrototypeDb } from '../prototypes'
import { circuits, type CircuitReport } from './circuits'
import { diffBlueprints, diffReport, type DiffReport } from './diff'
import type { TimeUnit } from './format'
import { inventory, type InventoryReport } from './inventory'
import { logistics, type LogisticsReport, type ResearchBonuses } from './logistics'
import { isSpacePlatform, power, type PowerReport } from './power'
import { production, surfaceProperties, type ItemRates, type ProductionReport } from './production'
import { validation, type ValidationReport } from './validation'

export * from './circuits'
export * from './diff'
export * from './match'
export * from './effects'
export * from './format'
export * from './inventory'
export * from './logistics'
export * from './power'
export * from './production'
export * from './validation'
export * from './belt-graph'
export * from './balancer'
export * from './belt-trace'

/**
 * Blueprint analysis (docs/spec/06-analysis.md). A pure function of
 * `(blueprint, PrototypeDb, settings)`; the renderer runs it in a Web Worker.
 */

export interface AnalysisSettings {
  timeUnit: TimeUnit
  /** Planet the blueprint is built on, for solar output and surface conditions (default `nauvis`). */
  planet?: string
  /** Built on a space platform in the planet's orbit; undefined detects it from the blueprint. */
  space?: boolean
  /** Recipe (furnaces) or resource (mining drills) assumed per entity name; see `ProductionSettings`. */
  assume?: Record<string, string>
  /** Research levels for belt stacking and inserter hand sizes (defaults: `DEFAULT_RESEARCH`). */
  research?: ResearchBonuses
}

export const DEFAULT_ANALYSIS_SETTINGS: AnalysisSettings = { timeUnit: 'minute' }

export interface AnalysisResult {
  /** Whether game data was available; rate-based reports need it. */
  hasGameData: boolean
  /** Time unit the UI shows rates in; report rates are per second. */
  timeUnit: TimeUnit
  inventory: InventoryReport
  /** Needs game data; null without it. */
  power: PowerReport | null
  /** Needs game data; null without it. */
  production: ProductionReport | null
  /** Needs game data; null without it. */
  logistics: LogisticsReport | null
  /** Structural checks always; the rest with game data. */
  validation: ValidationReport
  /** Circuit networks and settings; works without game data. */
  circuits: CircuitReport
}

export function analyse(
  blueprint: Blueprint,
  db: PrototypeDb | null,
  settings: AnalysisSettings = DEFAULT_ANALYSIS_SETTINGS
): AnalysisResult {
  const lookup = db ? dbPrototypeLookup(db) : fallbackPrototypeLookup
  const layout = layoutBlueprint(blueprint, lookup)
  const planet = settings.planet ?? 'nauvis'
  const space = db ? (settings.space ?? isSpacePlatform(db, layout)) : false
  const powerReport = db
    ? power(db, layout, {
        ...(settings.planet ? { planet: settings.planet } : {}),
        ...(settings.space === undefined ? {} : { space: settings.space })
      })
    : null
  const machineRates = new Map<number, ItemRates>()
  const productionReport = db
    ? production(
        db,
        layout,
        {
          surface: surfaceProperties(db, planet, space),
          ...(settings.assume ? { assume: settings.assume } : {})
        },
        (index, rates) => machineRates.set(index, rates)
      )
    : null
  const logisticsReport = db
    ? logistics(db, layout, {
        ...(settings.research ? { research: settings.research } : {}),
        machineRates
      })
    : null
  return {
    hasGameData: db !== null,
    timeUnit: settings.timeUnit,
    inventory: inventory(blueprint, layout, db),
    power: powerReport,
    production: productionReport,
    logistics: logisticsReport,
    validation: validation(db, layout, { power: powerReport, production: productionReport }),
    circuits: circuits(layout, lookup)
  }
}

/**
 * Compares `before` with `after` (the blueprint on the canvas): the entity,
 * wire and tile diff plus material, power and production deltas (06 § 7).
 */
export function compare(
  before: Blueprint,
  after: Blueprint,
  db: PrototypeDb | null,
  settings: AnalysisSettings = DEFAULT_ANALYSIS_SETTINGS
): DiffReport {
  const lookup = db ? dbPrototypeLookup(db) : fallbackPrototypeLookup
  const diff = diffBlueprints(before, after, lookup)
  return diffReport(
    before,
    after,
    diff,
    analyse(before, db, settings),
    analyse(after, db, settings),
    lookup
  )
}
