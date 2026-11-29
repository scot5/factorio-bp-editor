import clsx from 'clsx'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  choicesFor,
  currentChoiceName,
  findChoiceOption,
  type AgentChoice,
  type AgentConfigOption,
  type AgentStatus,
  type TranscriptItem
} from '@core/agent'
import { Markdown } from '../components/Markdown'
import { historyOf, transcriptOf, useAgent, type ArchivedChat } from '../store/agent'
import { SELECT, SMALL_BUTTON } from './form-styles'
import { ProposalCard } from './ProposalCard'

/** Quick prompts under the input (07 § UI). */
const QUICK_ACTIONS = [
  'Explain this blueprint',
  'Find bottlenecks',
  'Suggest improvements',
  'Explain selection'
] as const

const STATUS_DOT: Record<AgentStatus['state'], string> = {
  stopped: 'bg-ink-muted',
  starting: 'bg-accent',
  ready: 'bg-ok',
  error: 'bg-danger'
}

function statusText(status: AgentStatus, busy: boolean): string {
  switch (status.state) {
    case 'stopped':
      return 'Not started: sending a message starts the agent'
    case 'starting':
      return 'Starting the agent…'
    case 'ready': {
      const name = status.agent?.title ?? status.agent?.name ?? 'Agent'
      const version = status.agent?.version ? ` ${status.agent.version}` : ''
      return `${busy ? 'Working' : 'Connected'}: ${name}${version}`
    }
    case 'error':
      return status.authRequired ? 'Not logged in' : 'Agent error'
  }
}

/** What the transcript area shows: the current chat, the history list, or one earlier chat. */
type View = { mode: 'chat' } | { mode: 'history' } | { mode: 'archived'; chatId: number }

/** The agent chat for one document (docs/spec/07-agent-acp.md § UI). */
export function AgentPanel({ docId }: Readonly<{ docId: string }>): React.JSX.Element {
  const status = useAgent((s) => s.status)
  const preferences = useAgent((s) => s.preferences)
  const options = useAgent((s) => s.sessions[docId])
  const history = useAgent((s) => historyOf(s, docId))
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [view, setView] = useState<View>({ mode: 'chat' })
  const transcript = useAgent((s) => transcriptOf(s, docId))
  const [text, setText] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const archived = view.mode === 'archived' ? history.find((c) => c.id === view.chatId) : undefined
  const showChat = view.mode === 'chat' || (view.mode === 'archived' && !archived)

  useEffect(() => {
    useAgent.getState().setPanelOpen(true)
    return () => useAgent.getState().setPanelOpen(false)
  }, [])

  // Keep the newest message in view while it streams.
  const last = transcript.items.at(-1)
  const lastSize = last && 'text' in last ? last.text.length : 0
  useLayoutEffect(() => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [transcript.items.length, lastSize])

  const send = (message: string): void => {
    const trimmed = message.trim()
    if (!trimmed || transcript.busy) return
    setText('')
    setView({ mode: 'chat' })
    void useAgent.getState().send(docId, trimmed)
  }

  const newChat = (): void => {
    setView({ mode: 'chat' })
    void useAgent.getState().newChat(docId)
  }

  return (
    <div className="flex h-full flex-col" data-testid="agent-panel">
      <StatusLine
        status={status}
        busy={transcript.busy}
        model={options && findChoiceOption(options, 'model')}
        onSettings={() => setSettingsOpen((open) => !open)}
      />
      {settingsOpen && <AgentSettings options={options} />}
      {preferences.noticeAccepted && (
        <ChatBar
          canStartNew={transcript.items.length > 0 || options !== undefined}
          chats={history.length}
          historyShown={view.mode !== 'chat'}
          onNewChat={newChat}
          onHistory={() => setView(view.mode === 'chat' ? { mode: 'history' } : { mode: 'chat' })}
        />
      )}
      <div
        ref={scroller}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2"
        data-testid="agent-transcript"
      >
        {!preferences.noticeAccepted && <PrivacyNotice />}
        {view.mode === 'history' && (
          <HistoryList chats={history} onOpen={(chatId) => setView({ mode: 'archived', chatId })} />
        )}
        {archived && (
          <ArchivedChatView chat={archived} onBack={() => setView({ mode: 'history' })} />
        )}
        {showChat && preferences.noticeAccepted && transcript.items.length === 0 && (
          <p className="text-ink-muted">
            Ask about this blueprint. The agent reads it through tools and can only propose changes;
            you decide what is applied.
          </p>
        )}
        {showChat && transcript.items.map((item) => <ItemView key={item.id} item={item} />)}
        {showChat && transcript.busy && last?.kind !== 'agent' && (
          <p className="animate-pulse text-ink-muted" data-testid="agent-thinking">
            Thinking…
          </p>
        )}
      </div>
      <ProposalCard docId={docId} />
      <div
        className={clsx(
          'shrink-0 space-y-1.5 border-t border-edge p-2',
          !preferences.noticeAccepted && 'hidden'
        )}
      >
        {!transcript.busy && (
          <div className="flex flex-wrap gap-1">
            {QUICK_ACTIONS.map((action, i) => (
              <button
                key={action}
                className={SMALL_BUTTON}
                onClick={() => send(action)}
                data-testid={`agent-quick-${i}`}
              >
                {action}
              </button>
            ))}
          </div>
        )}
        <div className="flex gap-1">
          <textarea
            className="min-h-[3.5rem] flex-1 resize-none rounded border border-edge bg-panel-2 p-1 outline-none focus:border-accent/60"
            placeholder="Message the agent (Enter sends, Shift+Enter for a new line)"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                send(text)
              }
            }}
            data-testid="agent-input"
          />
          {transcript.busy ? (
            <button
              className="rounded border border-danger/60 px-2 text-danger hover:bg-danger/10"
              onClick={() => void useAgent.getState().cancel(docId)}
              data-testid="agent-stop"
            >
              Stop
            </button>
          ) : (
            <button
              className="rounded bg-accent px-2 font-medium text-accent-ink disabled:opacity-40"
              disabled={!text.trim()}
              onClick={() => send(text)}
              data-testid="agent-send"
            >
              Send
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function StatusLine({
  status,
  busy,
  model,
  onSettings
}: Readonly<{
  status: AgentStatus
  busy: boolean
  /** The session's model option, when the agent reported one. */
  model: AgentConfigOption | undefined
  onSettings(): void
}>): React.JSX.Element {
  return (
    <div className="shrink-0 space-y-1 border-b border-edge px-2 py-1.5">
      <div className="flex items-center gap-1.5">
        <span className={clsx('h-2 w-2 shrink-0 rounded-full', STATUS_DOT[status.state])} />
        <span className="min-w-0 flex-1 truncate" data-testid="agent-status">
          {statusText(status, busy)}
        </span>
        {status.state === 'ready' && model && (
          <span
            className="max-w-[40%] shrink-0 truncate text-ink-muted"
            title={`Model: ${currentChoiceName(model)}`}
            data-testid="agent-model"
          >
            {currentChoiceName(model)}
          </span>
        )}
        {status.state === 'error' && (
          <button
            className={SMALL_BUTTON}
            onClick={() => void useAgent.getState().restart()}
            data-testid="agent-restart"
          >
            {status.authRequired ? 'Retry' : 'Restart agent'}
          </button>
        )}
        <button
          className={SMALL_BUTTON}
          title="Agent settings"
          aria-label="Agent settings"
          onClick={onSettings}
          data-testid="agent-settings-button"
        >
          ⚙
        </button>
      </div>
      {status.state === 'error' && (
        <div className="space-y-1 text-[11px]" data-testid="agent-error">
          {status.authRequired ? (
            <p>
              Claude Code is not logged in. Run <code className="font-mono">claude</code> in a
              terminal, log in, then press Retry. The app never sees your credentials.
            </p>
          ) : (
            <p className="text-danger">{status.message}</p>
          )}
          {status.stderrTail && (
            <details>
              <summary className="cursor-pointer text-ink-muted">Agent output</summary>
              <pre className="max-h-32 overflow-auto font-mono text-[10px] whitespace-pre-wrap">
                {status.stderrTail}
              </pre>
            </details>
          )}
        </div>
      )}
    </div>
  )
}

/** Shown until the user accepts it (07 § Privacy). */
function PrivacyNotice(): React.JSX.Element {
  return (
    <div className="space-y-2 rounded border border-accent/60 p-2" data-testid="agent-notice">
      <p className="font-medium">Before you start</p>
      <p>
        The agent is Claude, running through your own Claude Code login. To answer, it receives your
        messages, a short summary of the open document and the results of the blueprint tools it
        calls (names, numbers, small JSON). The app never sees or stores your Claude credentials.
      </p>
      <p>
        No game files are sent. Screenshots of your blueprint are sent only if you allow them in the
        agent settings (⚙). The agent can only propose changes; you review and accept them.
      </p>
      <button
        className="rounded bg-accent px-2 py-0.5 font-medium text-accent-ink"
        onClick={() => void useAgent.getState().setPreferences({ noticeAccepted: true })}
        data-testid="agent-notice-accept"
      >
        Continue
      </button>
    </div>
  )
}

/** New chat and History, above the transcript (07 § New chat and history). */
function ChatBar({
  canStartNew,
  chats,
  historyShown,
  onNewChat,
  onHistory
}: Readonly<{
  canStartNew: boolean
  chats: number
  historyShown: boolean
  onNewChat(): void
  onHistory(): void
}>): React.JSX.Element {
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-edge px-2 py-1">
      <button
        className={SMALL_BUTTON}
        disabled={!canStartNew}
        title="Start a new chat; this one moves to the history"
        onClick={onNewChat}
        data-testid="agent-new-chat"
      >
        New chat
      </button>
      <button
        className={clsx(SMALL_BUTTON, historyShown && 'border-accent/60')}
        disabled={chats === 0 && !historyShown}
        aria-pressed={historyShown}
        onClick={onHistory}
        data-testid="agent-history-button"
      >
        {historyShown ? 'Back to chat' : `History (${chats})`}
      </button>
    </div>
  )
}

function chatTime(chat: ArchivedChat): string {
  return new Date(chat.endedAt).toLocaleString(undefined, {
    dateStyle: 'short',
    timeStyle: 'short'
  })
}

function messageCount(chat: ArchivedChat): string {
  const n = chat.transcript.items.filter((i) => i.kind === 'user').length
  return `${n} ${n === 1 ? 'message' : 'messages'}`
}

/** The document's earlier chats, newest first. */
function HistoryList({
  chats,
  onOpen
}: Readonly<{ chats: ArchivedChat[]; onOpen(chatId: number): void }>): React.JSX.Element {
  if (chats.length === 0) {
    return <p className="text-ink-muted">No earlier chats for this blueprint.</p>
  }
  return (
    <ul className="space-y-1" data-testid="agent-history">
      {chats.map((chat) => (
        <li key={chat.id}>
          <button
            className="w-full rounded border border-edge/60 px-1.5 py-1 text-left hover:border-accent/60"
            onClick={() => onOpen(chat.id)}
            data-testid="agent-history-item"
          >
            <span className="block truncate">{chat.title}</span>
            <span className="block text-[10px] text-ink-muted">
              {chatTime(chat)} · {messageCount(chat)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

/** One earlier chat, read only. */
function ArchivedChatView({
  chat,
  onBack
}: Readonly<{ chat: ArchivedChat; onBack(): void }>): React.JSX.Element {
  return (
    <div className="space-y-2" data-testid="agent-archived-chat">
      <div className="flex items-center gap-1.5 text-ink-muted">
        <span className="min-w-0 flex-1 truncate">Earlier chat · {chatTime(chat)}</span>
        <button className={SMALL_BUTTON} onClick={onBack} data-testid="agent-history-back">
          All chats
        </button>
      </div>
      {chat.transcript.items.map((item) => (
        <ItemView key={item.id} item={item} />
      ))}
    </div>
  )
}

const CHOICE_LABELS: Record<AgentChoice, string> = { model: 'Model', effort: 'Reasoning' }

/**
 * A model or reasoning picker (07 § Model and reasoning). It lists what the
 * agent reported for this document's session (or the last one), else the
 * fallback aliases.
 */
function ChoiceSelect({
  choice,
  options
}: Readonly<{ choice: AgentChoice; options: AgentConfigOption[] | undefined }>): React.JSX.Element {
  const value = useAgent((s) => s.preferences[choice])
  const lastOptions = useAgent((s) => s.lastOptions)
  const reported = options ?? lastOptions
  const unsupported = reported !== undefined && findChoiceOption(reported, choice) === undefined
  const choices = choicesFor(reported, choice)
  const listed = value === null || choices.some((c) => c.value === value)
  return (
    <label className="flex items-center gap-1.5">
      <span className="w-20 shrink-0">{CHOICE_LABELS[choice]}</span>
      <select
        className={clsx(SELECT, 'min-w-0 flex-1')}
        value={value ?? ''}
        disabled={unsupported}
        title={unsupported ? 'This agent offers no such choice' : undefined}
        onChange={(e) =>
          void useAgent.getState().setPreferences({ [choice]: e.target.value || null })
        }
        data-testid={`agent-choice-${choice}`}
      >
        <option value="">Agent default</option>
        {choices.map((c) => (
          <option key={c.value} value={c.value} title={c.description}>
            {c.name}
          </option>
        ))}
        {!listed && <option value={value}>{value}</option>}
      </select>
    </label>
  )
}

/** Agent settings (07 § Permissions, § Privacy, § Model and reasoning). */
function AgentSettings({
  options
}: Readonly<{ options: AgentConfigOption[] | undefined }>): React.JSX.Element {
  const preferences = useAgent((s) => s.preferences)
  const set = (
    patch: Parameters<ReturnType<typeof useAgent.getState>['setPreferences']>[0]
  ): void => void useAgent.getState().setPreferences(patch)
  return (
    <div
      className="shrink-0 space-y-1 border-b border-edge bg-panel-2 px-2 py-1.5"
      data-testid="agent-settings"
    >
      <ChoiceSelect choice="model" options={options} />
      <ChoiceSelect choice="effort" options={options} />
      <p className="text-[10px] text-ink-muted">
        Model and reasoning apply to open chats right away and to new ones.
      </p>
      <label className="flex items-start gap-1.5">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={preferences.allowScreenshots}
          onChange={(e) => set({ allowScreenshots: e.target.checked })}
          data-testid="agent-allow-screenshots"
        />
        <span>Allow screenshots to the agent (a picture of the canvas, when it asks)</span>
      </label>
      <label className="flex items-start gap-1.5">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={preferences.allowWebSearch}
          onChange={(e) => set({ allowWebSearch: e.target.checked })}
          data-testid="agent-allow-web"
        />
        <span>
          Agent may search the web{' '}
          <span className="text-ink-muted">(applies to new chats; restart the agent)</span>
        </span>
      </label>
    </div>
  )
}

const TOOL_STATUS: Record<string, string> = {
  pending: 'text-ink-muted',
  in_progress: 'text-accent',
  completed: 'text-ok',
  failed: 'text-danger'
}

function ItemView({ item }: Readonly<{ item: TranscriptItem }>): React.JSX.Element {
  switch (item.kind) {
    case 'user':
      return (
        <div
          className="ml-6 rounded bg-panel-3 px-2 py-1 whitespace-pre-wrap"
          data-testid="agent-user"
        >
          {item.text}
        </div>
      )
    case 'agent':
      return (
        <div data-testid="agent-message">
          <Markdown text={item.text} />
        </div>
      )
    case 'thought':
      return (
        <details className="text-ink-muted">
          <summary className="cursor-pointer select-none">Thinking</summary>
          <p className="mt-1 whitespace-pre-wrap">{item.text}</p>
        </details>
      )
    case 'tool':
      return (
        <details className="rounded border border-edge/60 px-1.5 py-1" data-testid="tool-card">
          <summary className="flex cursor-pointer items-center gap-1.5 select-none">
            <span className="min-w-0 flex-1 truncate">{item.title}</span>
            <span className={clsx('text-[10px]', TOOL_STATUS[item.status])}>
              {item.status.replace('_', ' ')}
            </span>
          </summary>
          {item.input && <Preview label="Input" text={item.input} />}
          {item.output && <Preview label="Result" text={item.output} />}
        </details>
      )
    case 'plan':
      return (
        <ul className="space-y-0.5 rounded border border-edge/60 p-1.5" data-testid="agent-plan">
          {item.entries.map((entry, i) => (
            <li
              key={i}
              className={clsx(entry.status === 'completed' && 'text-ink-muted line-through')}
            >
              {entry.status === 'in_progress' ? '▸ ' : '• '}
              {entry.content}
            </li>
          ))}
        </ul>
      )
    case 'permission':
      return <PermissionCard item={item} />
    case 'error':
      return (
        <p className="text-danger" data-testid="agent-turn-error">
          {item.text}
        </p>
      )
    case 'stop':
      return (
        <p className="text-ink-muted" data-testid="agent-stopped">
          {item.reason === 'cancelled'
            ? 'Stopped.'
            : `Stopped: ${item.reason.replaceAll('_', ' ')}.`}
        </p>
      )
  }
}

function Preview({ label, text }: Readonly<{ label: string; text: string }>): React.JSX.Element {
  return (
    <div className="mt-1">
      <div className="text-[10px] text-ink-muted">{label}</div>
      <pre className="max-h-40 overflow-auto rounded bg-panel-2 p-1 font-mono text-[10px] whitespace-pre-wrap">
        {text}
      </pre>
    </div>
  )
}

function answerText(chosen: string | undefined, answer: string | null | undefined): string {
  if (chosen) return chosen
  return answer === null ? 'Dismissed' : 'No longer needed'
}

function PermissionCard({
  item
}: Readonly<{ item: Extract<TranscriptItem, { kind: 'permission' }> }>): React.JSX.Element {
  const { request } = item
  const chosen = request.options.find((o) => o.id === item.answer)
  return (
    <div className="space-y-1 rounded border border-accent/60 p-1.5" data-testid="permission-card">
      <p className="font-medium">{request.title}</p>
      {request.input && (
        <pre className="max-h-24 overflow-auto rounded bg-panel-2 p-1 font-mono text-[10px] whitespace-pre-wrap">
          {request.input}
        </pre>
      )}
      {item.closed ? (
        <p className="text-ink-muted" data-testid="permission-answer">
          {answerText(chosen?.name, item.answer)}
        </p>
      ) : (
        <div className="flex flex-wrap gap-1">
          {request.options.map((option) => (
            <button
              key={option.id}
              className={clsx(
                SMALL_BUTTON,
                option.kind.startsWith('allow') ? 'text-ink' : 'text-danger'
              )}
              onClick={() => void useAgent.getState().respond(request.requestId, option.id)}
              data-testid={`permission-option-${option.id}`}
            >
              {option.name}
            </button>
          ))}
          <button
            className={SMALL_BUTTON}
            onClick={() => void useAgent.getState().respond(request.requestId, null)}
            data-testid="permission-dismiss"
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  )
}
