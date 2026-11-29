import { useEffect, useState } from 'react'
import type { UpdateStatus } from '@core/updates'

/**
 * The status bar's update notice (docs/spec/01-architecture.md § Packaging and
 * updates): a downloaded update offers a restart; where the app cannot update
 * itself, a newer version links to its release page. Nothing shows otherwise.
 */
export function UpdateNotice(): React.JSX.Element | null {
  const [status, setStatus] = useState<UpdateStatus>({ state: 'disabled' })

  useEffect(() => {
    const off = window.api.updates.onStatus(setStatus)
    void window.api.updates.getStatus().then(setStatus)
    return off
  }, [])

  if (status.state === 'ready') {
    return (
      <button
        className="text-accent underline-offset-2 hover:underline"
        onClick={() => void window.api.updates.install()}
        data-testid="update-install"
      >
        <span>Version {status.version} is ready · Restart to update</span>
      </button>
    )
  }
  if (status.state !== 'available') return null
  if (status.mode === 'auto') {
    return (
      <span className="text-ink-muted" data-testid="update-progress">
        Downloading version {status.version}
        {status.percent === undefined ? '…' : ` (${status.percent} %)`}
      </span>
    )
  }
  return (
    <button
      className="text-accent underline-offset-2 hover:underline"
      onClick={() => void window.api.updates.openDownload()}
      data-testid="update-download"
    >
      <span>Version {status.version} is available · Download</span>
    </button>
  )
}
