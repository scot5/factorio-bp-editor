import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useState } from 'react'
import type { AssetStatus } from '@core/ipc'
import { AgentSettings } from '../panels/AgentSettings'
import { useAssets } from '../store/assets'

/**
 * The ⚙ button in the status bar and the Settings dialog it opens
 * (docs/spec/04-visualization.md § Settings). `Ctrl+,` opens it too.
 */
export function SettingsButton(): React.JSX.Element {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === ',') {
        e.preventDefault()
        setOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <>
      <button
        className="rounded px-1 leading-4 text-ink-muted hover:bg-panel-3 hover:text-ink"
        title="Settings (Ctrl+,)"
        aria-label="Settings"
        onClick={() => setOpen(true)}
        data-testid="settings-button"
      >
        ⚙
      </button>
      {open && <SettingsDialog onClose={() => setOpen(false)} />}
    </>
  )
}

function SettingsDialog({ onClose }: Readonly<{ onClose(): void }>): React.JSX.Element {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60" />
        <Dialog.Content
          className="fixed top-1/2 left-1/2 flex max-h-[85vh] w-[min(520px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-md border border-edge bg-panel p-4 shadow-2xl"
          data-testid="settings-dialog"
        >
          <Dialog.Title className="m-0 text-[15px] font-semibold">Settings</Dialog.Title>
          <Dialog.Description className="sr-only">
            The Factorio install the app reads, and the agent settings.
          </Dialog.Description>
          <GameSettings />
          <section className="space-y-1.5">
            <h3 className="m-0 text-[13px] font-semibold">Agent</h3>
            <AgentSettings options={undefined} />
          </section>
          <div className="flex justify-end">
            <Dialog.Close className="btn" data-testid="settings-close">
              Close
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** What the Game section says about the install. */
function installText(status: AssetStatus): string {
  if (status.state === 'detecting') return 'Looking for Factorio…'
  if (!status.install) return 'Factorio not found'
  const how = status.install.chosen ? 'chosen folder' : 'found automatically'
  return `Factorio ${status.install.version} (${how})`
}

/** What the Game section says about the game data. */
function dataText(status: AssetStatus): string {
  switch (status.state) {
    case 'ready':
      return 'Game data loaded.'
    case 'loading':
      return status.message ?? 'Loading game data…'
    case 'error':
      return status.message ?? 'Loading the game data failed.'
    case 'not-loaded':
      return 'Game data not loaded yet: loading starts Factorio for about half a minute.'
    default:
      return 'Without game data the app uses built-in sizes and shows no icons or sprites.'
  }
}

/** The Game section: the install folder, and loading the game data (03 § Install detection). */
function GameSettings(): React.JSX.Element {
  const status = useAssets((s) => s.status)
  const [refused, setRefused] = useState(false)
  const busy = status.state === 'detecting' || status.state === 'loading'
  const choose = async (): Promise<void> => {
    const choice = await useAssets.getState().chooseGamePath()
    if (choice !== 'cancelled') setRefused(choice === 'invalid')
  }
  const detect = (): void => {
    setRefused(false)
    void useAssets.getState().clearGamePath()
  }
  const load = (): void => void useAssets.getState().load()
  return (
    <section className="space-y-1.5" data-testid="settings-game" data-state={status.state}>
      <h3 className="m-0 text-[13px] font-semibold">Game</h3>
      <p className="m-0" data-testid="settings-game-install">
        <span>{installText(status)}</span>
      </p>
      {status.install && (
        <p
          className="m-0 font-mono text-[11px] break-all text-ink-muted"
          data-testid="settings-game-path"
          data-chosen={status.install.chosen ? 'true' : 'false'}
        >
          {status.install.path}
        </p>
      )}
      <p className="m-0 text-ink-muted">{dataText(status)}</p>
      {refused && (
        <p className="m-0 text-danger" role="alert">
          That folder is not a Factorio install (it needs data/base and the game executable).
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          className="btn"
          disabled={busy}
          onClick={() => void choose()}
          data-testid="settings-choose-game"
        >
          Choose folder…
        </button>
        {status.install?.chosen && (
          <button
            className="btn"
            disabled={busy}
            onClick={detect}
            title="Forget the chosen folder and look for Factorio again"
            data-testid="settings-detect-game"
          >
            Find automatically
          </button>
        )}
        {status.install && (
          <button
            className="btn"
            disabled={busy}
            onClick={load}
            title="Starts Factorio to read its prototypes and icons"
            data-testid="settings-load-game"
          >
            {status.state === 'ready' ? 'Reload game data' : 'Load game data'}
          </button>
        )}
      </div>
    </section>
  )
}
