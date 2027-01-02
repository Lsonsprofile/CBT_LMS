import { lazy } from 'react'

export function lazyWithRetry(importer: Parameters<typeof lazy>[0]) {
  return lazy(async () => {
    let lastError: unknown

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await importer()
      } catch (error) {
        lastError = error
        if (attempt < 2) {
          // Retrying a lazy module load is safe: it only repeats a static asset GET.
          await new Promise((resolve) => setTimeout(resolve, 250 * (2 ** attempt)))
        }
      }
    }

    throw lastError
  })
}
