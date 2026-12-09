import { useState } from 'react'
import type { Scenario } from '@core/sim'
import { SlotMapping } from '../panels/SharedScenarios'
import type { SharedOutcome } from '../store/shared-scenarios'

/** The prefix of a shared scenario's value in the Debug tool window's scenario picker. */
export const SHARED_OPTION = 'shared:'

/**
 * Apply of a shared scenario outside the Library panel: `start` reads it and
 * opens the slot mapping, which `view` shows with the outcome.
 */
export function useSharedApply(): { start(id: string): void; view: React.JSX.Element } {
  const [applying, setApplying] = useState<{ id: string; scenario: Scenario } | null>(null)
  const [note, setNote] = useState<SharedOutcome | null>(null)
  const start = (id: string): void => {
    setNote(null)
    void window.api.library.readShared(id).then((read) => {
      if (read.ok) setApplying({ id, scenario: read.value })
      else setNote(read)
    })
  }
  const view = (
    <>
      {applying && (
        <SlotMapping
          sharedId={applying.id}
          scenario={applying.scenario}
          onDone={(outcome) => {
            setApplying(null)
            setNote(outcome)
          }}
        />
      )}
      {note && (
        <output
          className={note.ok ? 'm-0 block text-ink-muted' : 'm-0 block text-danger'}
          data-testid="debug-shared-note"
        >
          {note.message}
        </output>
      )}
    </>
  )
  return { start, view }
}
