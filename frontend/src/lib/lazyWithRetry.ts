import { lazy, type ComponentType } from 'react'

type LazyModule<T extends ComponentType<never>> = {
  default: T
}

export function lazyWithRetry<T extends ComponentType<never>>(
  importer: () => Promise<LazyModule<T>>,
  attempts = 3,
) {
  return lazy(async () => {
    let lastError: unknown

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return await importer()
      } catch (error) {
        lastError = error
        if (attempt + 1 < attempts) {
          // Retrying a lazy module load is safe: it only repeats a static asset GET.
          await new Promise((resolve) => setTimeout(resolve, 250 * (2 ** attempt)))
        }
      }
    }

    throw lastError
  })
}
