/**
 * Typed contract between the renderer and the main process.
 * See docs/spec/01-architecture.md § IPC contract.
 *
 * Channel names and payload types live here so main, preload and renderer share
 * one definition. Grow `BridgeApi` as features land; never expose raw
 * `ipcRenderer` to the renderer.
 */
import type { ChatFile } from './agent/chat-file'
import type { ToolResult } from './agent/tools'
import type {
  AgentEvent,
  AgentPreferences,
  AgentStatus,
  AgentStopReason,
  AgentToolCall
} from './agent/types'
import type {
  LibraryEntry,
  BookConversion,
  BookImport,
  FolderBookChanges,
  FolderReplaceInput,
  FolderReplaceResult,
  FolderTree,
  LibraryEntryData,
  LibraryEntryUpdate,
  LibraryFolder,
  LibraryIndex,
  LibraryResult,
  LibraryVariantData,
  LibraryVariantUpdate,
  NewLibraryEntry,
  NewLibraryVariant
} from './library'
import type { JsonObject } from './codec'
import type { ResearchBonuses } from './analysis/logistics'
import type { SavedPanels } from './panels'
import type { Scenario } from './sim/scenario'
import type { SharedEntry, SharedIndex } from './sim/shared'
import type { SimFile, SimRead } from './sim/sim-file'
import type { UpdateStatus } from './updates'
import type { PrototypeDb } from './prototypes/db'

export const IpcChannel = {
  AppGetInfo: 'app:get-info',
  FilesOpenBlueprint: 'files:open-blueprint',
  FilesSaveBlueprint: 'files:save-blueprint',
  FilesOpenScenario: 'files:open-scenario',
  FilesSaveScenario: 'files:save-scenario',
  ClipboardReadText: 'clipboard:read-text',
  ClipboardWriteText: 'clipboard:write-text',
  AssetsGetStatus: 'assets:get-status',
  AssetsLoad: 'assets:load',
  AssetsChooseGamePath: 'assets:choose-game-path',
  AssetsClearGamePath: 'assets:clear-game-path',
  AssetsGetDb: 'assets:get-db',
  UiGetSections: 'ui:get-sections',
  UiSetSections: 'ui:set-sections',
  UiGetResearch: 'ui:get-research',
  UiSetResearch: 'ui:set-research',
  UiGetPanels: 'ui:get-panels',
  UiSetPanels: 'ui:set-panels',
  UpdatesGetStatus: 'updates:get-status',
  UpdatesInstall: 'updates:install',
  UpdatesOpenDownload: 'updates:open-download',
  /** One channel for the library's calls: the first argument names the call (08). */
  LibraryCall: 'library:call',
  AgentGetStatus: 'agent:get-status',
  AgentStart: 'agent:start',
  AgentStop: 'agent:stop',
  AgentPrompt: 'agent:prompt',
  AgentCancel: 'agent:cancel',
  AgentNewChat: 'agent:new-chat',
  AgentSetResume: 'agent:set-resume',
  AgentRespondPermission: 'agent:respond-permission',
  AgentToolResult: 'agent:tool-result',
  AgentGetPreferences: 'agent:get-preferences',
  AgentSetPreferences: 'agent:set-preferences',
  /** main → renderer event */
  AssetsStatusChanged: 'assets:status-changed',
  /** main → renderer event (01 § Packaging and updates) */
  UpdatesStatusChanged: 'updates:status-changed',
  /** main → renderer event (docs/spec/07-agent-acp.md) */
  AgentEvent: 'agent:event',
  /** main → renderer: the agent called a blueprint tool; answered with AgentToolResult */
  AgentToolCall: 'agent:tool-call'
} as const

export type IpcChannel = (typeof IpcChannel)[keyof typeof IpcChannel]

export interface AppInfo {
  appVersion: string
  electronVersion: string
  chromeVersion: string
  nodeVersion: string
  platform: string
}

export interface OpenedFile {
  /** File name without directory. */
  name: string
  contents: string
}

/** Largest blueprint text file the app will open (a 75 MB-JSON book is ~6 MB as a string). */
export const MAX_BLUEPRINT_FILE_BYTES = 32 * 1024 * 1024

/** Game data status (docs/spec/03-game-assets.md). */
export type AssetState =
  | 'detecting' // looking for the install / cache
  | 'no-install' // no Factorio found; ask the user
  | 'not-loaded' // install found, no cache for this version + mods yet
  | 'loading' // running the dumps and building the cache
  | 'ready'
  | 'error'

/** How the game folder picker ended. */
export type GamePathChoice = 'chosen' | 'invalid' | 'cancelled'

export interface AssetStatus {
  state: AssetState
  /** `chosen`: the user picked this folder (Settings), so it overrides detection. */
  install?: { path: string; version: string; chosen?: boolean }
  mods?: { name: string; version: string; downloaded?: true }[]
  /** Progress text while loading, or the error message. */
  message?: string
  /** True when loading failed because the game is running. */
  gameRunning?: boolean
}

/**
 * Which collapsible panel sections are open, by section id (true = open).
 * Ids not listed use the section's default. See docs/spec/04-visualization.md § Side panel.
 */
export type SectionState = Record<string, boolean>

/** Limits on a saved `SectionState`, so a bad renderer cannot bloat settings.json. */
export const MAX_SECTION_IDS = 200
export const MAX_SECTION_ID_LENGTH = 64

/** Keeps the valid entries of untrusted section state (string ids within limits, boolean values). */
export function sanitizeSectionState(value: unknown): SectionState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: SectionState = {}
  for (const [id, open] of Object.entries(value).slice(0, MAX_SECTION_IDS)) {
    if (typeof open === 'boolean' && id.length > 0 && id.length <= MAX_SECTION_ID_LENGTH)
      out[id] = open
  }
  return out
}

export interface BridgeApi {
  app: {
    getInfo(): Promise<AppInfo>
  }
  files: {
    /** Shows an open dialog; `null` when cancelled. */
    openBlueprint(): Promise<OpenedFile | null>
    /** Shows a save dialog; `false` when cancelled. */
    saveBlueprint(contents: string, suggestedName: string): Promise<boolean>
    /** Opens a `.fbe-scenario.json` file (at most 8 MB); `null` when cancelled. */
    openScenario(): Promise<OpenedFile | null>
    /** Saves a `.fbe-scenario.json` file; `false` when cancelled. */
    saveScenario(contents: string, suggestedName: string): Promise<boolean>
  }
  clipboard: {
    readText(): Promise<string>
    writeText(text: string): Promise<void>
  }
  assets: {
    getStatus(): Promise<AssetStatus>
    /** Runs Factorio's data and icon dumps (only on user request). */
    load(): Promise<AssetStatus>
    /** Folder picker for the game: `invalid` if the folder is not a Factorio install. */
    chooseGamePath(): Promise<GamePathChoice>
    /** Forgets the folder the user picked and detects the install again. */
    clearGamePath(): Promise<AssetStatus>
    /** The prototype database, or null when not ready. */
    getDb(): Promise<PrototypeDb | null>
    onStatus(listener: (status: AssetStatus) => void): () => void
  }
  /** App updates from GitHub Releases (01 § Packaging and updates). */
  updates: {
    getStatus(): Promise<UpdateStatus>
    /** Restarts into a downloaded update. */
    install(): Promise<void>
    /** Opens the new version's release page in the browser. */
    openDownload(): Promise<void>
    onStatus(listener: (status: UpdateStatus) => void): () => void
  }
  ui: {
    /** Saved open/closed state of collapsible panel sections. */
    getSections(): Promise<SectionState>
    /** Replaces the saved section state. */
    setSections(state: SectionState): Promise<void>
    /** Saved research levels for the logistics report (06 § 3). */
    getResearch(): Promise<ResearchBonuses>
    /** Replaces the saved research levels. */
    setResearch(research: ResearchBonuses): Promise<void>
    /** Saved side panel widths and open tool windows (04 § Side panels). */
    getPanels(): Promise<SavedPanels>
    /** Replaces the saved side panel layout. */
    setPanels(panels: SavedPanels): Promise<void>
  }
  /** The blueprint library (docs/spec/08-library.md); failures come back as `{ ok: false, message }`. */
  library: {
    list(): Promise<LibraryResult<LibraryIndex>>
    /** An entry's blueprint string and saved undo history. */
    read(id: string): Promise<LibraryResult<LibraryEntryData>>
    create(entry: NewLibraryEntry): Promise<LibraryResult<LibraryEntry>>
    /** Overwrites an entry's string (Save). */
    update(id: string, entry: LibraryEntryUpdate): Promise<LibraryResult<LibraryEntry>>
    /** A variant's definition and history, with its base's string (10 § Library). */
    readVariant(id: string): Promise<LibraryResult<LibraryVariantData>>
    /** A new variant of a blueprint entry, with nothing set. */
    createVariant(variant: NewLibraryVariant): Promise<LibraryResult<LibraryEntry>>
    /** Overwrites a variant's definition (Save). */
    updateVariant(id: string, variant: LibraryVariantUpdate): Promise<LibraryResult<LibraryEntry>>
    /** The entry's saved agent chat, or null (08 § Agent chat). */
    readChat(id: string): Promise<LibraryResult<ChatFile | null>>
    writeChat(id: string, chat: ChatFile): Promise<LibraryResult<void>>
    /** The entry's debug config (09 § Persistence); a broken file comes back with `broken`. */
    readSim(id: string): Promise<LibraryResult<SimRead>>
    writeSim(id: string, file: SimFile): Promise<LibraryResult<void>>
    /** The shared scenario library (09 § Scenario library). */
    listShared(): Promise<LibraryResult<SharedIndex>>
    readShared(id: string): Promise<LibraryResult<Scenario>>
    /** Saves a scenario with slots as a new shared scenario. */
    createShared(scenario: Scenario): Promise<LibraryResult<SharedEntry>>
    removeShared(id: string): Promise<LibraryResult<void>>
    renameEntry(id: string, title: string): Promise<LibraryResult<void>>
    /** With `slot`: takes that slot in the folder, moving later ones up to the next gap (08 § Folders and books). */
    moveEntry(id: string, folder: string | null, slot?: number): Promise<LibraryResult<void>>
    removeEntry(id: string): Promise<LibraryResult<void>>
    createFolder(name: string, parent: string | null): Promise<LibraryResult<LibraryFolder>>
    renameFolder(id: string, name: string): Promise<LibraryResult<void>>
    moveFolder(id: string, parent: string | null, slot?: number): Promise<LibraryResult<void>>
    /** Sets a folder's book description, icons or active slot. */
    setFolderBook(id: string, changes: FolderBookChanges): Promise<LibraryResult<LibraryFolder>>
    /** Replaces a folder from a decoded book: matched children replaced, the rest added (08 § Replacing a folder). */
    replaceFolder(
      id: string,
      input: FolderReplaceInput
    ): Promise<LibraryResult<FolderReplaceResult>>
    /** Imports a decoded book (`blueprint_book` payload) as a folder tree at the end of `parent`. */
    importBook(parent: string | null, book: JsonObject): Promise<LibraryResult<BookImport>>
    /** A folder with every entry's string and variants, to export as a book (`exportFolder`). */
    readFolderTree(id: string): Promise<LibraryResult<FolderTree>>
    /** What converting book entries into folders did at load, once; null after (or when none). */
    takeConversion(): Promise<LibraryResult<BookConversion | null>>
    /** Deletes the folder, its subfolders and their entries. */
    removeFolder(id: string): Promise<LibraryResult<void>>
  }
  /** The optional ACP agent (docs/spec/07-agent-acp.md). Nothing starts until `start` or `prompt`. */
  agent: {
    getStatus(): Promise<AgentStatus>
    /** Spawns the agent and runs `initialize`; resolves to the new status. */
    start(): Promise<AgentStatus>
    /** Stops the agent process and drops every session. */
    stop(): Promise<void>
    /**
     * Sends a prompt in the document's session (starting the agent and the
     * session when needed). Updates arrive through `onEvent`; resolves when the turn ends.
     */
    prompt(docId: string, text: string): Promise<AgentStopReason>
    /** Cancels the document's running turn. */
    cancel(docId: string): Promise<void>
    /** Closes the document's session; the next prompt starts a fresh one (New chat). */
    newChat(docId: string): Promise<void>
    /** The saved session a document's next session resumes (a library chat, 08 § Agent chat); null for none. */
    setResume(docId: string, sessionId: string | null): Promise<void>
    /** Answers a permission request; `null` dismisses it (cancelled). */
    respondPermission(requestId: string, optionId: string | null): Promise<void>
    onEvent(listener: (event: AgentEvent) => void): () => void
    /**
     * Answers the agent's blueprint tool calls (07 § Blueprint tools). The
     * renderer registers one handler; its result goes back to the agent.
     */
    onToolCall(handler: (call: AgentToolCall) => Promise<ToolResult>): () => void
    /** Screenshots, web search and the privacy notice (07 § Permissions, § Privacy). */
    getPreferences(): Promise<AgentPreferences>
    /**
     * Changes some preferences; resolves to all of them. Web search applies to
     * new sessions; model and reasoning also to the open ones.
     */
    setPreferences(patch: Partial<AgentPreferences>): Promise<AgentPreferences>
  }
}
