import clsx from 'clsx'
import { formatRate, formatWatts, type DeltaRow, type DiffReport } from '@core/analysis'
import { displayName, type PrototypeDb } from '@core/prototypes'
import { Icon } from '../components/Icon'
import { useAnalysis } from '../store/analysis'
import { useAssets } from '../store/assets'
import { ADDED, REMOVED, signed } from './diff-styles'
import { Section } from './Section'

/**
 * The power, production and bill-of-materials deltas of a diff (06 § 7), for
 * the Compare section (`prefix` "diff") and the proposal card ("proposal").
 * Section ids and test ids are `<prefix>.power` / `<prefix>-power` and so on.
 */
export function DeltaSections({
  report,
  prefix
}: Readonly<{ report: DiffReport; prefix: string }>): React.JSX.Element {
  const db = useAssets((s) => s.db)
  const unit = useAnalysis((s) => s.settings.timeUnit)
  return (
    <>
      {report.power && <PowerDelta power={report.power} prefix={prefix} />}

      {report.production && report.production.length > 0 && (
        <Section id={`${prefix}.production`} title="Production" summary={report.production.length}>
          <DeltaList
            testId={`${prefix}-production`}
            rows={report.production}
            db={db}
            format={(v) => formatRate(v, unit)}
          />
        </Section>
      )}

      {report.materials.length > 0 && (
        <Section
          id={`${prefix}.materials`}
          title="Bill of materials"
          summary={report.materials.length}
        >
          <DeltaList testId={`${prefix}-materials`} rows={report.materials} db={db} />
        </Section>
      )}
    </>
  )
}

function PowerDelta({
  power,
  prefix
}: Readonly<{
  power: NonNullable<DiffReport['power']>
  prefix: string
}>): React.JSX.Element | null {
  const rows = (
    [
      ['Peak draw', power.peak],
      ['Drain', power.drain],
      ['Generation', power.generation]
    ] as const
  ).filter(([, v]) => v.before !== v.after)
  if (rows.length === 0) return null
  return (
    <Section
      id={`${prefix}.power`}
      title="Power"
      summary={signed(power.peak.after - power.peak.before, formatWatts)}
    >
      <dl className="kv pb-2" data-testid={`${prefix}-power`}>
        {rows.map(([label, v]) => (
          <div key={label} className="contents">
            <dt>{label}</dt>
            <dd>
              {formatWatts(v.before)} → {formatWatts(v.after)}{' '}
              <span className="text-ink-muted">({signed(v.after - v.before, formatWatts)})</span>
            </dd>
          </div>
        ))}
      </dl>
    </Section>
  )
}

/** Item and fluid rows with their before → after values and the change. */
function DeltaList({
  rows,
  testId,
  db,
  format = (v) => v.toLocaleString('en')
}: Readonly<{
  rows: readonly DeltaRow[]
  testId: string
  db: PrototypeDb | null
  format?: (v: number) => string
}>): React.JSX.Element {
  return (
    <ul className="m-0 list-none px-1 pb-2" data-testid={testId}>
      {rows.map((r) => {
        const change = r.after - r.before
        return (
          <li
            key={`${r.type}:${r.name}:${r.quality ?? ''}`}
            className="flex items-center gap-2 px-2 py-0.5"
            title={`${format(r.before)} → ${format(r.after)}`}
            data-testid={`${testId}-row`}
          >
            <Icon kind={r.type} name={r.name} quality={r.quality} size={20} fallback="none" />
            <span className="min-w-0 flex-1 truncate">
              {displayName(db, r.type, r.name)}
              {r.quality && <span className="ml-1 text-accent">({r.quality})</span>}
            </span>
            <span className={clsx('font-mono tabular-nums', change > 0 ? ADDED : REMOVED)}>
              {signed(change, format)}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
