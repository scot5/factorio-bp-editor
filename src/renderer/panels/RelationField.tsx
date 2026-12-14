import {
  RELATION_KINDS,
  relationKindText,
  type Relation,
  type RelationKind,
  type RelationTarget
} from '@core/variants'
import { SELECT } from './form-styles'

/**
 * What an id parameter depends on (docs/spec/10-variants.md § Dependencies):
 * Independent, or an ingredient or a product of a parameter above it.
 */
export function RelationField({
  relation,
  targets,
  title,
  onChange,
  testId
}: Readonly<{
  relation: Relation | undefined
  /** The id parameters above it. */
  targets: readonly RelationTarget[]
  /** The parameter's title, for screen readers. */
  title: string
  onChange(relation: Relation | null): void
  testId: string
}>): React.JSX.Element {
  const first = targets[0]
  const known = targets.some((t) => t.id === relation?.of)
  const setKind = (kind: string): void => {
    const of = relation?.of ?? first?.id
    onChange(kind && of !== undefined ? { kind: kind as RelationKind, of } : null)
  }
  return (
    <div className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px]">
      <select
        className={SELECT}
        value={relation?.kind ?? ''}
        onChange={(event) => setKind(event.target.value)}
        disabled={!relation && !first}
        aria-label={`What ${title} depends on`}
        title={
          relation || first
            ? 'Let the game fill it in: the first ingredient for the first parameter that is an ingredient of a recipe, the second for the second'
            : 'It can only depend on an item or recipe parameter above it'
        }
        data-testid={testId}
      >
        <option value="">Independent</option>
        {RELATION_KINDS.map((kind) => (
          <option key={kind} value={kind}>
            {sentence(relationKindText(kind))}
          </option>
        ))}
      </select>
      {relation && (
        <select
          className={`${SELECT} min-w-0 flex-1`}
          value={relation.of}
          onChange={(event) => onChange({ kind: relation.kind, of: event.target.value })}
          aria-label={`The parameter ${title} depends on`}
          data-testid={`${testId}-of`}
        >
          {!known && <option value={relation.of}>{relation.of} (not above it)</option>}
          {targets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)
