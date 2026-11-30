import type { ReactNode } from 'react'

/** Line icons for the tool window stripes (18 px, current colour). */
function Svg({ children }: Readonly<{ children: ReactNode }>): React.JSX.Element {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  )
}

/** Blueprint: a grid sheet (Contents and Palette). */
export function BlueprintIcon(): React.JSX.Element {
  return (
    <Svg>
      <rect x="3.5" y="3.5" width="17" height="17" rx="1.5" />
      <path d="M3.5 9.5h17M3.5 14.5h17M9.5 3.5v17M14.5 3.5v17" />
    </Svg>
  )
}

/** Inspector: a magnifier. */
export function InspectorIcon(): React.JSX.Element {
  return (
    <Svg>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l5.5 5.5" />
    </Svg>
  )
}

/** Analysis: bars. */
export function AnalysisIcon(): React.JSX.Element {
  return (
    <Svg>
      <path d="M4 20.5h16" />
      <rect x="5.5" y="11" width="3" height="7" />
      <rect x="10.5" y="5" width="3" height="13" />
      <rect x="15.5" y="8.5" width="3" height="9.5" />
    </Svg>
  )
}

/** Agent: a chat bubble. */
export function AgentIcon(): React.JSX.Element {
  return (
    <Svg>
      <path d="M4 5.5h16v10H10l-4.5 4v-4H4z" />
      <path d="M8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01" />
    </Svg>
  )
}

/** Library: books on a shelf. */
export function LibraryIcon(): React.JSX.Element {
  return (
    <Svg>
      <path d="M4.5 4.5h3.5v15H4.5zM9.5 4.5h3.5v15H9.5z" />
      <path d="M14.5 5.5l3.3-.9 3.2 14-3.3.9z" />
    </Svg>
  )
}
