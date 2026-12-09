import { create } from 'zustand'

/**
 * The "Import a book" dialog: book strings waiting to be imported, shown one
 * at a time (empty from the Library panel's + Book). Every book string goes
 * through it, because a book is never opened as a document (08 § Folders and
 * books); dropping several book files queues them all.
 */
export const useBookImport = create<{
  /** The strings waiting, the shown one first. */
  queue: { id: number; text: string }[]
  ask(text: string): void
  /** Done with the shown one (imported or cancelled): shows the next. */
  close(): void
}>()((set) => ({
  queue: [],
  ask: (text) => set((s) => ({ queue: [...s.queue, { id: nextId++, text }] })),
  close: () => set((s) => ({ queue: s.queue.slice(1) }))
}))

let nextId = 1
