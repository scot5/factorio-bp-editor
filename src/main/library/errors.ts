/** The largest blueprint string an entry may hold (the decode limit of 02). */
export const MAX_ENTRY_BYTES = 64 * 1024 * 1024

/** A library failure the user is told about (`{ ok: false, message }`). */
export class LibraryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LibraryError'
  }
}
