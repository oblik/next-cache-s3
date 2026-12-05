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
 */
export function currentBuildId(): string {
  const buildId = workAsyncStorage.getStore()?.buildId
  if (buildId) return buildId

  throw new Error(
    "next-cache-s3: couldn't read the build ID from Next's work store. " +
      'This is unexpected and likely means a Next release changed its ' +
      'internals: please file an issue at ' +
      'https://github.com/oblik/next-cache-s3/issues. Until then, pass ' +
      '`buildId` to `createHandler` to work around it.'
  )
}

/**
 * The build ID in `<distDir>/BUILD_ID`, for the route cache. Next reads route
 * entries before it starts a render, so there's no work store to read it from
 * then. The file is written before `next build` prerenders anything.
 */
export function buildIdFromDistDir(serverDistDir: string): string {
  return readFileSync(join(serverDistDir, '..', 'BUILD_ID'), 'utf-8').trim()
}
