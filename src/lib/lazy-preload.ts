import { lazy, type ComponentType, type LazyExoticComponent } from 'react'

export type PreloadableLazy<T extends ComponentType> = LazyExoticComponent<T> & {
  preload: () => Promise<{ default: T }>
}

/**
 * React.lazy caches after its first render. This wrapper exposes the same
 * memoized import promise so a likely destination can begin loading before it
 * is rendered, without issuing duplicate chunk requests.
 */
export function lazyWithPreload<T extends ComponentType>(
  importer: () => Promise<{ default: T }>,
): PreloadableLazy<T> {
  let pending: Promise<{ default: T }> | undefined
  const load = () => {
    // Forget a rejected import so a later render or preload can retry the
    // download instead of replaying the same failure until a full reload.
    pending ??= importer().catch((error: unknown) => {
      pending = undefined
      throw error
    })
    return pending
  }
  return Object.assign(lazy(load), { preload: load })
}
