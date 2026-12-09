import { create } from 'zustand'

/**
 * The "Import a book" dialog: open with the string to import (empty from the
 * Library panel's + Book). Every book string goes through it, because a book
 * is never opened as a document (08 § Folders and books).
 */
export const useBookImport = create<{
  text: string | null
  ask(text: string): void
  close(): void
}>()((set) => ({
  text: null,
  ask: (text) => set({ text }),
  close: () => set({ text: null })
}))
