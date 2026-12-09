import { useEffect } from 'react'
import { SHARED_OPTION } from '../sim/shared-apply'
import { useShared } from '../store/shared-scenarios'

/**
 * The shared scenarios as an option group of the Debug tool window's scenario
 * picker (09 § Scenario library); choosing one starts `useSharedApply().start`.
 */
export function SharedOptions(): React.JSX.Element | null {
  const entries = useShared((s) => s.index.entries)
  useEffect(() => {
    if (!useShared.getState().loaded) void useShared.getState().refresh()
  }, [])
  if (entries.length === 0) return null
  return (
    <optgroup label="Apply a shared scenario">
      {entries.map((e) => (
        <option key={e.id} value={`${SHARED_OPTION}${e.id}`}>
          {e.title}
        </option>
      ))}
    </optgroup>
  )
}
