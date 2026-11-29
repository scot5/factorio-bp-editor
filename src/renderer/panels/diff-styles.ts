/** Overlay colours (docs/spec/04-visualization.md § Overlays); the canvas uses the same values. */
export const ADDED = 'text-[#7bd389]'
export const REMOVED = 'text-[#ff6b5b]'
export const CHANGED = 'text-[#f5d33d]'

function sign(n: number): string {
  if (n > 0) return '+'
  if (n < 0) return '−'
  return '±'
}

/** A change with its sign: `+3`, `−1.2 MW`. */
export const signed = (
  n: number,
  format: (v: number) => string = (v) => v.toLocaleString('en')
): string => `${sign(n)}${format(Math.abs(n))}`
