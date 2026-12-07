import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

type ReferenceManifest = {
  node?: Record<string, { filename?: string; exportedName?: string }>
}

let manifest: ReferenceManifest['node'] | undefined

// Maps `use cache` function IDs to their source, like it does server actions.
// Read once and lazily, since it only exists after a build.
function sourceOf(functionId: string): string | undefined {
  if (!manifest) {
    try {
      const file = path.join(
        process.cwd(),
        '.next/server/server-reference-manifest.json'
      )
      manifest = (
        JSON.parse(fs.readFileSync(file, 'utf8')) as ReferenceManifest
      ).node
    } catch {
      // Unreadable, or a custom `distDir`: fall back to the function ID.
    }
    manifest ??= {}
  }

  const ref = manifest[functionId]
  if (!ref?.filename) return undefined

  const file = ref.filename.replace(/\.[cm]?[jt]sx?$/, '')
  // Inline functions get generated names like `$$RSC_SERVER_CACHE_0`.
  return ref.exportedName && !ref.exportedName.startsWith('$$')
    ? `${file}/${ref.exportedName}`
    : file
}

/**
 * A storage path that shows where an entry comes from: the source file of its
 * `use cache` function, then its arguments, then a hash of the whole key so
 * the path stays unique.
 */
export function readableKey(cacheKey: string): string {
  const [functionId, args] = parseKey(cacheKey)
  const dir = functionId
    ? `${sourceOf(functionId) ?? functionId.slice(0, 8)}/${functionId.slice(0, 6)}-`
    : 'unknown/'
  return dir + slugWithHash(args, cacheKey)
}

/**
 * Like {@link readableKey}, for the route cache: the kind of entry, then the
 * route's pathname or the fetch's URL.
 */
export function readableRouteKey(cacheKey: string, fetchUrl?: string): string {
  // Next's route keys are `/route-cache/<kind>/<hash of the route>/$<pathname>`.
  // @see https://github.com/vercel/next.js/blob/v16.5.0/packages/next/src/server/lib/route-cache-key.ts
  const route = /^\/route-cache\/(\w+)\/\w+\/\$(.*)$/.exec(cacheKey)
  const [dir, name] = fetchUrl
    ? ['FETCH', fetchUrl]
    : route
      ? [route[1], route[2]]
      : ['unknown', cacheKey]
  return `${dir}/${slugWithHash(name, cacheKey)}`
}

function slugWithHash(text: string, cacheKey: string): string {
  const hash = createHash('md5').update(cacheKey).digest('hex').slice(0, 8)
  const slug = text
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
    .replace(/-$/, '')
  return `${slug ? `${slug}-` : ''}${hash}`
}

// Next encodes the key as `[functionId, args, implementation]`, where the
// last part holds the build ID or a hash of the code. It may append suffixes,
// e.g. a hash of the env vars the function reads, or encode binary arguments
// differently, so fall back to the key as is.
function parseKey(cacheKey: string): [string | undefined, string] {
  try {
    const parts: unknown = JSON.parse(
      cacheKey.slice(0, cacheKey.lastIndexOf(']') + 1)
    )
    if (Array.isArray(parts) && typeof parts[0] === 'string') {
      return [parts[0], JSON.stringify(parts[1] ?? '')]
    }
  } catch {
    // Handled below.
  }
  const functionId = /"([0-9a-f]{40,})"/.exec(cacheKey)?.[1]
  return [functionId, cacheKey.replace(functionId ?? '', '')]
}
