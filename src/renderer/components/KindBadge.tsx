import clsx from 'clsx'
import { KIND_STYLES, type BadgeKind } from './kinds'

export function KindBadge({ kind }: Readonly<{ kind: BadgeKind }>): React.JSX.Element {
  const k = KIND_STYLES[kind]
  return (
    <span
      title={k.label}
      className={clsx(
        'inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-sm px-0.5 text-[9px] font-bold text-white',
        k.className
      )}
    >
      {k.letter}
    </span>
  )
}
