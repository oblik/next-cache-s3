import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The one runtime import from Next's internals, since nothing public exposes
// the build ID during `next build`. The e2e tests catch a release moving it.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external.js'

/**
 * The build ID Next is rendering with, from the store it runs every render
 * in, which also holds it during `next build`, before `.next/BUILD_ID` is
 * written. Throws rather than letting the handler miss, since without it
 * nothing would ever be cached.
 *
 * The route cache passes `serverDistDir`, since Next reads route entries before
 * it starts a render, and then the ID is read from `<distDir>/BUILD_ID`. That's
 * written only after `next build` collects page data, which can run cached
 * fetches, but those run in a work store, and the file is there by the time
 * routes are prerendered.
 */
export function currentBuildId(serverDistDir?: string): string {
  const buildId = workAsyncStorage.getStore()?.buildId
  if (buildId) return buildId

  if (serverDistDir) {
    return readFileSync(join(serverDistDir, '..', 'BUILD_ID'), 'utf-8').trim()
  }

  throw new Error(
    "next-cache-s3: couldn't read the build ID from Next's work store. " +
      'This is unexpected and likely means a Next release changed its ' +
      'internals: please file an issue at ' +
      'https://github.com/oblik/next-cache-s3/issues. Until then, pass ' +
      '`buildId` to `createHandler` or `createRouteHandler` to work around it.'
  )
}

let warnedNotDurable = false

/**
 * Whether Next keyed a `use cache` entry by what produces it rather than by
 * build: with `experimental.durableUseCacheEntries` (Next 16.5+, on by default
 * in Turbopack production builds), the key holds a hash of the function's code,
 * the Next version and the env vars it reads. Otherwise, e.g. with webpack or
 * in `next dev`, it falls back to the deployment or build ID. Throws on Next
 * versions without the feature, since `sticky` would never apply there.
 */
export function isDurableKey(cacheKey: string): boolean {
  const store = workAsyncStorage.getStore()
  if (!store) return false // Outside Next's renders, e.g. in unit tests

  // The flag Next itself reads to pick durable keys, missing before 16.5.
  if (!('durableUseCacheEntries' in store)) {
    throw new Error('next-cache-s3: `sticky` needs Next 16.5 or later')
  }
  if (!store.durableUseCacheEntries) {
    if (!warnedNotDurable) {
      warnedNotDurable = true
      console.warn(
        '[next-cache-s3] `sticky` needs durable `use cache` keys, which ' +
          'Next only makes in Turbopack production builds with ' +
          '`experimental.durableUseCacheEntries`. Keeping entries per build.'
      )
    }
    return false
  }

  // Even with the flag on, Next falls back to the build or deployment ID for a
  // function it has no code hash for.
  return ![store.buildId, store.deploymentId].some(
    (id) => id && cacheKey.includes(id)
  )
}
