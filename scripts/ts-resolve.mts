/**
 * Lets Node run src/core directly (`node --import ./scripts/ts-resolve.ts`):
 * core imports its modules without extensions, as Vite resolves them, so an
 * import that Node cannot resolve is retried with `.ts` and `/index.ts`.
 */
import { registerHooks } from 'node:module'

const RELATIVE = /^\.\.?\//

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (error) {
      if (!RELATIVE.test(specifier)) throw error
      for (const suffix of ['.ts', '/index.ts']) {
        try {
          return next(specifier + suffix, context)
        } catch {
          // Try the next suffix.
        }
      }
      throw error
    }
  }
})
