import type { CacheControl } from 'next/dist/server/lib/cache-control.js'
import type {
  CacheHandlerContext,
  CacheHandlerValue,
} from 'next/dist/server/lib/incremental-cache/index.js'
import type {
  CachedRouteKind,
  IncrementalCacheValue,
} from 'next/dist/server/response-cache/types.js'
// Next's own LRU, as its built-in handlers use. Tests catch a release changing it.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { LRUCache } from 'next/dist/server/lib/lru-cache.js'
import { createHash } from 'node:crypto'
import {
  tagsState,
  type TagsManager,
  type TagsManifest,
} from './TagsManager.js'
import type { HandlerStorage } from './types.js'
import { currentBuildId } from './utils/buildId.js'
import { createLogger, type Logger } from './utils/debug.js'
import { memorySizeOf } from './utils/memorySize.js'
import { readableRouteKey } from './utils/readableKey.js'
import { deserialize, serialize } from './utils/serialize.js'

export interface GetContext {
  softTags?: string[]
  revalidate?: number
  fetchUrl?: string
}

export interface SetContext {
  cacheControl?: CacheControl
  tags?: string[]
  fetchUrl?: string
}

/** What's stored for a route, a fetch or an image. */
interface RouteEntry {
  lastModified: number
  cacheControl?: CacheControl
  tags: string[]
  value: IncrementalCacheValue
}

export interface RouteHandlerOptions {
  buildId?: string
  memorySize: number
}

// Where Next keeps the tags of a page or route handler entry.
// @see https://github.com/vercel/next.js/blob/v16.4.6/packages/next/src/lib/constants.ts
const NEXT_CACHE_TAGS_HEADER = 'x-next-cache-tags'

/**
 * Next's route cache (the `cacheHandler` option): the HTML, RSC and segment
 * data of prerendered routes. Next creates a `cacheHandler` per request, so
 * this holds the state and {@link createRouteHandler} wraps it in a class.
 * Tags come from the same manifest as the `use cache` handlers', since Next's
 * own tag checks for route entries only see this instance's revalidations.
 */
export class RouteHandler {
  log: Logger

  lruCache?: LRUCache<RouteEntry>

  /** Set from the first context Next creates a handler with. */
  serverDistDir?: string
  /**
   * `next dev` writes no `BUILD_ID`, and only reads the fetch cache from the
   * handler, which isn't worth sharing there.
   */
  dev?: boolean

  constructor(
    protected storage: HandlerStorage,
    protected tagsManager: TagsManager,
    protected options: RouteHandlerOptions
  ) {
    this.log = createLogger('RouteHandler')

    if (options.memorySize) {
      this.lruCache = new LRUCache(
        options.memorySize,
        // Not the stored object's size: that one is compressed, and a page
        // takes over 20 times as much memory.
        (entry, key) => memorySizeOf(entry) + key.length,
        this.log ? (k: string) => this.log?.(`LRU: ${k} evicted`) : undefined
      )
    }
  }

  tags?: Readonly<TagsManifest>

  /**
   * For fetch entries, Next passes the page's implicit tags as `softTags`, and
   * the fetch's `revalidate`.
   */
  async get(
    cacheKey: string,
    ctx: GetContext = {}
  ): Promise<CacheHandlerValue | null> {
    if (this.dev) return null
    let filename = cacheKey

    try {
      // Fails open, unlike `Handler`, since it can read the build ID from a
      // file rather than from Next's internals.
      filename = this.keyToFilename(cacheKey, ctx.fetchUrl)

      try {
        // Cheap: the manager refreshes its copy in the background.
        this.tags = await this.tagsManager.getTags()
      } catch (error) {
        // Like `Handler#refreshTags`, keeps the last copy.
        logError('failed to read tags manifest', error)
      }

      const cached = this.lruCache?.get(filename)
      const valid = cached && this.validEntry(filename, cached, ctx)
      // Another instance has likely stored a fresh copy since the revalidation
      // that invalidated this one.
      if (valid) return valid

      const stored = await this.readFromStorage(filename)
      return (stored && this.validEntry(filename, stored, ctx)) ?? null
    } catch (error) {
      logError(`failed to read ${filename}`, error)
      return null
    }
  }

  protected validEntry(
    filename: string,
    entry: RouteEntry,
    { softTags = [], revalidate }: GetContext
  ): CacheHandlerValue | undefined {
    const { value } = entry
    let { lastModified, cacheControl } = entry

    // See `Handler#validEntry`.
    if (Date.now() - lastModified > this.tagsManager.maxEntryAgeMs) {
      return undefined
    }

    const state = tagsState(
      this.tags,
      [...entry.tags, ...softTags],
      lastModified
    )
    if (state === 'expired') {
      this.log?.(`get(${filename}): had an expired tag`)
      return undefined
    }

    // Past its `revalidate`, Next serves the entry while it renders or fetches
    // a new one in the background.
    if (state === 'stale') {
      if (value.kind === ('FETCH' as CachedRouteKind.FETCH)) {
        // Next takes a fetch's `revalidate` from the fetch, not the entry, so
        // the entry is made that old instead.
        lastModified -= (revalidate || value.revalidate) * 1000 + 1
      } else {
        // 1 rather than 0, which means "dynamic" to Next.
        cacheControl = { revalidate: 1, expire: cacheControl?.expire }
      }
    }

    return { lastModified, cacheControl, value }
  }

  protected async readFromStorage(
    filename: string
  ): Promise<RouteEntry | undefined> {
    const object = await this.storage.get(filename)
    if (!object) return undefined

    const entry = await deserialize<RouteEntry>(
      object.body,
      !!this.storage.readable
    )
    // Stored as an object, since JSON has no `Map`.
    const { value } = entry
    if ('segmentData' in value && value.segmentData) {
      value.segmentData = new Map(Object.entries(value.segmentData))
    }

    this.lruCache?.set(filename, entry)
    return entry
  }

  async set(
    cacheKey: string,
    value: IncrementalCacheValue | null,
    ctx: SetContext
  ): Promise<void> {
    // Pages Router 404s, which this handler doesn't support.
    if (!value || this.dev) return
    let filename = cacheKey

    try {
      filename = this.keyToFilename(cacheKey, ctx.fetchUrl)
      const entry: RouteEntry = {
        lastModified: Date.now(),
        cacheControl: ctx.cacheControl,
        // Fetch entries' tags come only in the context.
        tags: [...(ctx.tags ?? []), ...tagsOf(value)],
        value,
      }

      const body = await serialize(
        {
          ...(this.storage.readable && { key: cacheKey }),
          ...entry,
          value:
            'segmentData' in value && value.segmentData
              ? {
                  ...value,
                  segmentData: Object.fromEntries(value.segmentData),
                }
              : value,
        },
        !!this.storage.readable
      )

      this.lruCache?.set(filename, entry)
      await this.storage.put(filename, body)
    } catch (error) {
      // A failed write only costs a render later.
      logError(`failed to write ${filename}`, error)
    }
  }

  async revalidateTag(
    tags: string | string[],
    durations?: { expire?: number }
  ) {
    this.log?.('revalidateTag:', tags, durations)
    // Next calls `updateTags` on the `use cache` handlers too, and the manager
    // writes them all at once.
    this.tagsManager.updateTags(Array.isArray(tags) ? tags : [tags], durations)
  }

  /** Next passes fetches' URL to both `get` and `set`. */
  protected keyToFilename(cacheKey: string, fetchUrl?: string) {
    const buildId = (this.options.buildId ??= currentBuildId(
      this.serverDistDir
    ))

    // Hashed, since keys hold the whole pathname, which can be longer than
    // object names allow (255 bytes per segment on filesystems, 1024 on S3).
    const id = this.storage.readable
      ? readableRouteKey(cacheKey, fetchUrl)
      : createHash('md5').update(cacheKey).digest('hex')
    let filename = `build/${buildId}/route-cache/${id}.json`
    if (!this.storage.readable) filename += '.br'
    return filename
  }
}

/**
 * Wraps a {@link RouteHandler} in the class Next expects as `cacheHandler`.
 * Every instance Next creates shares its state.
 */
export function routeHandlerClass(handler: RouteHandler) {
  return class NextCacheS3RouteHandler {
    constructor(ctx: CacheHandlerContext) {
      handler.serverDistDir ??= ctx.serverDistDir
      handler.dev ??= ctx.dev
    }

    get(cacheKey: string, ctx?: GetContext) {
      return handler.get(cacheKey, ctx)
    }

    set(
      cacheKey: string,
      value: IncrementalCacheValue | null,
      ctx: SetContext
    ) {
      return handler.set(cacheKey, value, ctx)
    }

    revalidateTag(tags: string | string[], durations?: { expire?: number }) {
      return handler.revalidateTag(tags, durations)
    }

    resetRequestCache() {}
  }
}

function tagsOf(value: IncrementalCacheValue): string[] {
  if ('tags' in value && value.tags) return value.tags
  const header =
    'headers' in value ? value.headers?.[NEXT_CACHE_TAGS_HEADER] : undefined
  return typeof header === 'string' ? header.split(',') : []
}

function logError(message: string, error: unknown) {
  console.error(`[next-cache-s3] ${message}:`, error)
}
