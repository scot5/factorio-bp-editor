import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import type { AgentPreferences } from '@core/agent'
import type { ResearchBonuses } from '@core/analysis'
import type { SectionState } from '@core/ipc'
import type { SavedPanels } from '@core/panels'

/** App settings, stored as JSON in `<userData>/settings.json` (docs/spec/01-architecture.md § Persistence). */
export interface Settings {
  /** Factorio install chosen by the user; overrides detection. */
  gamePath?: string
  /** Open/closed state of collapsible panel sections (docs/spec/04-visualization.md § Side panel). */
  sections?: SectionState
  /** Research levels for the logistics report (docs/spec/06-analysis.md § 3). */
  research?: ResearchBonuses
  /** Side panel widths and open tool windows (docs/spec/04-visualization.md § Side panels). */
  panels?: SavedPanels
  /**
   * A custom ACP agent command (docs/spec/07-agent-acp.md). When absent, the
   * bundled Claude adapter runs with Electron's Node.
   */
  agent?: { command?: string; args?: string[] } & Partial<AgentPreferences>
}

export class SettingsStore {
  private settings: Settings

  constructor(private readonly file: string) {
    this.settings = SettingsStore.read(file)
  }

  get(): Settings {
    return this.settings
  }

  update(patch: Partial<Settings>): void {
    this.settings = { ...this.settings, ...patch }
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(this.settings, null, 2))
  }

  private static read(file: string): Settings {
    if (!existsSync(file)) return {}
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
      return parsed && typeof parsed === 'object' ? (parsed as Settings) : {}
    } catch {
      return {} // corrupt settings: start fresh
    }
  }
}
