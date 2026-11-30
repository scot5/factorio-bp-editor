import { create } from 'zustand'
import type { BookPath } from '@core/model'
import { compareSlice, type CompareState } from './compare'

/**
 * Comparison of the blueprint on the canvas with another open blueprint
 * (docs/spec/06-analysis.md § 7 Diff), computed in the analysis worker.
 */

/** A blueprint in an open document: the document and the book path to it. */
export interface DiffTarget {
  docId: string
  path: BookPath
}

interface DiffState extends CompareState {
  /** What the blueprint on the canvas is compared with; null when not comparing. */
  target: DiffTarget | null
  /** Draw the diff on the canvas. */
  overlay: boolean
  setTarget(target: DiffTarget | null): void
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
