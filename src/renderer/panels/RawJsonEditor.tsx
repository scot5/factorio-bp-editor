import { useState } from 'react'
import { replaceEntity } from '@core/edit'
import type { BookPath, EntityLayout } from '@core/model'
import { useDocuments, type CommandResult } from '../store/documents'

interface Props {
  entity: EntityLayout
  path: BookPath
  onResult(result: CommandResult): void
}

/**
 * The inspector's Raw JSON view (docs/spec/05-editing.md § Inspector editing).
 * Edit opens the JSON as text; Apply checks it against the entity schema and
 * replaces the entity in one undo step, keeping every key as written.
 */
export function RawJsonEditor({ entity, path, onResult }: Readonly<Props>): React.JSX.Element {
  const runCommand = useDocuments((s) => s.runCommand)
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const text = JSON.stringify(entity.entity, null, 2)

  if (draft === null) {
    return (
      <>
        <div className="panel-title mt-2 flex items-center justify-between">
          <span>Raw JSON</span>
          <button
            type="button"
            className="rounded px-1.5 text-[11px] font-normal normal-case hover:bg-white/10"
            onClick={() => setDraft(text)}
            data-testid="raw-json-edit"
          >
            Edit
          </button>
        </div>
        <pre
          className="mx-3 mb-3 max-h-[50vh] overflow-auto rounded bg-panel-2 p-2 font-mono text-[11px] leading-snug"
          data-testid="raw-json"
        >
          {text}
        </pre>
      </>
    )
  }

  const cancel = (): void => {
    setDraft(null)
    setError(null)
  }
  const apply = (): void => {
    let parsed: unknown
    try {
      parsed = JSON.parse(draft)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return
    }
    const result = runCommand(replaceEntity, { path, index: entity.index, entity: parsed })
    if (!result.ok) {
      setError(result.message)
      return
    }
    onResult(result)
    cancel()
  }

  return (
    <>
      <div className="panel-title mt-2">Raw JSON</div>
      <div className="mx-3 mb-3">
        <textarea
          autoFocus
          spellCheck={false}
          className="h-[40vh] w-full resize-y rounded border border-edge bg-panel-2 p-2 font-mono text-[11px] leading-snug"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
            setError(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              cancel()
            } else if (event.key === 'Enter' && event.ctrlKey) {
              event.preventDefault()
              apply()
            }
          }}
          data-testid="raw-json-input"
        />
        {error && (
          <p className="my-1 text-[11px] text-danger" data-testid="raw-json-error">
            {error}
          </p>
        )}
        <div className="mt-1 flex justify-end gap-1.5">
          <button type="button" className="btn" onClick={cancel}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={apply}
            data-testid="raw-json-apply"
          >
            Apply
          </button>
        </div>
      </div>
    </>
  )
}
