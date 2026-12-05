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
