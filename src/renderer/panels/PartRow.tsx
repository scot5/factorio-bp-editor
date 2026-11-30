import { RichText } from '../components/RichText'
import { SMALL_BUTTON } from './form-styles'

/** A scenario part in a list: its text, "target missing" when unbound, Edit and remove. */
export function PartRow({
  text,
  missing,
  onEdit,
  onRemove,
  testId
}: Readonly<{
  text: string
  missing: boolean
  onEdit?: () => void
  onRemove(): void
  testId: string
}>): React.JSX.Element {
  return (
    <div className="flex items-start gap-1.5" data-testid={testId}>
      <span className="min-w-0 flex-1 break-words">
        <RichText text={text} />
        {missing && <span className="text-danger"> · target missing</span>}
      </span>
      {onEdit && (
        <button
          type="button"
          className={SMALL_BUTTON}
          onClick={onEdit}
          data-testid={`${testId}-edit`}
        >
          Edit
        </button>
      )}
      <button
        type="button"
        className={SMALL_BUTTON}
        onClick={onRemove}
        aria-label="Remove"
        title="Remove"
        data-testid={`${testId}-remove`}
      >
        ×
      </button>
    </div>
  )
}
