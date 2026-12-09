import { create } from 'zustand'
import { compareSlice, type CompareState } from './compare'

/**
 * Comparison of the blueprint on the canvas with another open blueprint
 * (docs/spec/06-analysis.md § 7 Diff), computed in the analysis worker.
 */

interface DiffState extends CompareState {
  /** The open document whose blueprint the one on the canvas is compared with; null when not comparing. */
  target: string | null
  /** Draw the diff on the canvas. */
  overlay: boolean
  setTarget(target: string | null): void
  setOverlay(on: boolean): void
}

export const useDiff = create<DiffState>()((set) => ({
  ...compareSlice<DiffState>(set),
  target: null,
  overlay: true,

  setTarget(target) {
    set({ target })
  },

  setOverlay(overlay) {
    set({ overlay })
  }
}))

/**
 * The deltas of the agent's open proposal: the document's blueprint against
 * the draft (07 § Proposal review). One at a time, for the card on screen.
 */
export const useProposalDeltas = create<CompareState>()((set) => compareSlice<CompareState>(set))
