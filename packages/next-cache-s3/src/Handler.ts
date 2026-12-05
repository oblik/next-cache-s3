import type {
  CacheEntry,
  CacheHandler,
  Timestamp,
} from 'next/dist/server/lib/cache-handlers/types.js'
import { createHash } from 'node:crypto'
import type { TagsManager, TagsManifest } from './TagsManager.js'
import type { HandlerStorage } from './types.js'
import { decode, encode } from './utils/compress.js'
import { currentBuildId } from './utils/buildId.js'
import { createLogger, type Logger } from './utils/debug.js'
import { LRUCache } from './utils/LRUCache.js'
import { readableKey } from './utils/readableKey.js'
import {
  replaceBuffers,
  replaceBuffersReadable,
  reviveBuffers,
} from './utils/reviveBuffers.js'
import { streamFromBuffer, streamToBuffer } from './utils/streams.js'

/**
 * An entry with its value buffered, so every `get` can hand out a new stream
 * without keeping the one Next passed to `set`.
 */
type BufferedEntry = {
  entry: Omit<CacheEntry, 'value'>
  value: Buffer
}

export interface HandlerOptions {
  name: string
  buildId?: string
  lruSize: number
  sticky: boolean
  compress: boolean
  base64: boolean
  readableKeys: boolean
  readableData: boolean
  persist: boolean
  recheck: boolean
}

export class Handler implements CacheHandler {
  log: Logger

  lruCache?: LRUCache<BufferedEntry>

  constructor(
    protected storage: HandlerStorage,
    protected tagsManager: TagsManager,
    protected options: HandlerOptions
  ) {
    this.log = createLogger(`Handler/${this.options.name}`)

    if (this.options.lruSize) {
      this.lruCache = new LRUCache(
        this.options.lruSize,
        // Like Next's built-in handler, which also keeps empty values from
        // having a size of 0.
        // @see https://github.com/vercel/next.js/blob/v16.4.6/packages/next/src/server/lib/cache-handlers/default.ts
        (v, key) => v.value.byteLength + key.length,
        this.log ? (k: string) => this.log?.(`LRU: ${k} evicted`) : undefined
      )
    }
  }

  tags?: Readonly<TagsManifest>

  async refreshTags() {
    try {
      this.tags = await this.tagsManager.getTags()
    } catch (error) {
      // Next rethrows handler errors and fails the request, so keep the last
      // copy instead, or none: serving entries without tag checks beats
      // turning every request into a render.
      logError('failed to read tags manifest', error)
    }
  }

  /**
   * Leaves out the `softTags` parameter, which Next passes for handlers whose
   * `getExpiration` returns `Infinity` to mean "I'll check soft tags in `get`".
   * Ours returns a timestamp instead, so Next checks them itself.
   */
  async get(cacheKey: string): Promise<undefined | CacheEntry> {
    const filename = this.keyToFilename(cacheKey)

    try {
      const pending = this.pendingSets.get(filename)
      if (pending) {
        const buffered = await pending
        return buffered && this.validEntry(filename, unbuffer(buffered))
      }

      const cached = this.lruCache?.get(filename)
      if (cached) {
        const entry = this.validEntry(filename, unbuffer(cached))
        // Another instance has likely stored a fresh copy since the
        // revalidation that invalidated this one, and a storage read is far
        // cheaper than a render.
        if (entry || !this.options.recheck) return entry
      }

      if (!this.options.persist) return undefined

      const stored = await this.readFromStorage(filename)
      return stored && this.validEntry(filename, stored)
    } catch (error) {
      // Next rethrows handler errors and fails the request, so it's a miss.
      logError(`failed to read ${filename}`, error)
      return undefined
    }
  }

  protected validEntry(
    filename: string,
    entry: CacheEntry
  ): CacheEntry | undefined {
    const now = Date.now()

    // Next marks entries as deleted this way, since the handler interface has
    // no `delete`.
    // @see https://github.com/vercel/next.js/blob/v16.4.6/packages/next/src/server/lib/cache-handlers/default.ts
    if (entry.expire < 0) return undefined

    // Next's built-in handler drops entries at `revalidate`, since stale ones
    // in memory aren't worth keeping. Ours persist, and the `use cache` wrapper
    // serves an entry past its `revalidate` while regenerating it, so readers
    // don't wait on a render.
    if (now > entry.timestamp + entry.expire * 1000) return undefined

    // An entry this old may have had a tag expire that has since been evicted
    // from the manifest, so its tags can no longer tell whether it's valid.
    if (now - entry.timestamp > this.tagsManager.maxEntryAgeMs) return undefined

    for (const tag of entry.tags) {
      const { expiresAt, stalesAt } = this.tags?.[tag] ?? {}

      // A future `expiresAt` is a `revalidateTag` with an `expire`, which
      // doesn't apply until then.
      if (expiresAt && entry.timestamp <= expiresAt && expiresAt <= now) {
        this.log?.(`get(${filename}): had an expired tag`)
        return undefined
      }

      // Makes the `use cache` wrapper serve it while regenerating it.
      if (stalesAt && entry.timestamp <= stalesAt) entry.revalidate = -1
    }

    return entry
  }

  /**
   * Lets a `get` wait for a `set` of the same key in progress, as the handler
   * contract requires. Holds the handler's own promise rather than Next's
   * `pendingEntry`, which keeps the async context of the request that created
   * it reachable. Resolves with `undefined` when `set` stores nothing.
   * @see https://github.com/vercel/next.js/blob/v16.4.6/packages/next/src/server/lib/cache-handlers/types.ts
   */
  pendingSets = new Map<string, Promise<BufferedEntry | undefined>>()

  /** Also caches what it reads in the LRU. */
  protected async readFromStorage(
    filename: string
  ): Promise<CacheEntry | undefined> {
    const object = await this.storage.get(filename)
    if (!object) return undefined

    const json = this.options.compress
      ? await decode(object.body)
      : object.body.toString('utf-8')
    const { value, ...entry } = reviveBuffers(
      JSON.parse(json)
    ) as BufferedEntry['entry'] & { value: Buffer; key?: string }
    // Only there for whoever reads the file, with `readableData`.
    delete entry.key

    const buffered = { entry, value }
    this.lruCache?.set(filename, buffered)
    return unbuffer(buffered)
  }

  async set(
    cacheKey: string,
    pendingEntry: Promise<CacheEntry>
  ): Promise<void> {
    const filename = this.keyToFilename(cacheKey)

    let resolvePending!: (entry: BufferedEntry | undefined) => void
    const pendingPromise = new Promise<BufferedEntry | undefined>(
      (resolve) => (resolvePending = resolve)
    )
    this.pendingSets.set(filename, pendingPromise)

    try {
      let buffered: BufferedEntry
      try {
        const { value, ...entry } = await pendingEntry
        // `cacheLife({ expire: 0 })`: the `use cache` wrapper regenerates
        // these on every read, so storing them is a wasted write.
        if (entry.expire === 0) return

        // Buffered rather than kept, since a handler must not hold on to the
        // stream after `set` resolves.
        buffered = { entry, value: await streamToBuffer(value) }
      } catch (error) {
        // The render failed, or its stream errored partway through, which Next
        // reports itself. A partial value isn't worth storing.
        this.log?.(`set(${filename}): entry failed`, error)
        return
      }

      // Waiting readers don't need to wait for the storage write too.
      resolvePending(buffered)
      this.lruCache?.set(filename, buffered)

      if (!this.options.persist) return

      const { readableData, base64 } = this.options
      const replacer = readableData
        ? replaceBuffersReadable
        : base64
          ? replaceBuffers
          : undefined
      const json = JSON.stringify(
        {
          ...(readableData && { key: cacheKey }),
          ...buffered.entry,
          value: buffered.value,
        },
        replacer,
        readableData ? 2 : undefined
      )
      const body = this.options.compress
        ? await encode(json)
        : Buffer.from(json, 'utf-8')

      await this.storage.put(filename, body)
    } catch (error) {
      // A failed write only costs a regeneration later.
      logError(`failed to write ${filename}`, error)
    } finally {
      // No-op if already resolved with the entry.
      resolvePending(undefined)
      // A later `set` of the same key may have replaced it.
      if (this.pendingSets.get(filename) === pendingPromise) {
        this.pendingSets.delete(filename)
      }
    }
  }

  /**
   * Called with a request's soft tags, which `revalidatePath` expires. Next
   * treats every entry created at or before the returned timestamp as a miss.
   * @see https://github.com/vercel/next.js/blob/v16.4.6/packages/next/src/server/lib/cache-handlers/default.ts
   */
  async getExpiration(tags: string[]): Promise<Timestamp> {
    const now = Date.now()
    let expiration = 0

    for (const tag of tags) {
      const expiresAt = this.tags?.[tag]?.expiresAt
      // Next's built-in handler returns a future expiry as is, which makes
      // Next discard every entry regenerated until then, so every request
      // re-renders. Ignoring it until it passes is how regular tags work too.
      if (!expiresAt || expiresAt > now) continue
      expiration = Math.max(expiration, expiresAt)
    }

    return expiration
  }

  async updateTags(
    tags: string[],
    durations?: { expire?: number }
  ): Promise<void> {
    this.log?.('updateTags:', tags, durations)
    // Applied to the manager's manifest rather than to `this.tags`, which is
    // only as recent as this handler's last `refreshTags`.
    this.tagsManager.updateTags(tags, durations)
  }

  protected keyToFilename(cacheKey: string) {
    // Read on first use, since only renders have it, and kept since it can't
    // change within a process. Throws outside `get`'s and `set`'s error
    // handling, so that a missing build ID fails requests loudly instead of
    // making every one a miss.
    const buildId = (this.options.buildId ??= currentBuildId())

    // Next puts the build ID in the key, so leaving it out keeps keys the same
    // across deploys. The function ID part still depends on `.next/cache`, so
    // they differ between build machines.
    if (this.options.sticky) cacheKey = cacheKey.replace(buildId, '')

    const id = this.options.readableKeys
      ? readableKey(cacheKey)
      : createHash('md5').update(cacheKey).digest('hex')
    let filename = `${this.options.name}/${id}.json`

    // Under a prefix per build, so a lifecycle rule can expire old builds.
    if (!this.options.sticky) filename = `build/${buildId}/${filename}`
    if (this.options.compress) filename += '.br'

    return filename
  }
}

function unbuffer({ entry, value }: BufferedEntry): CacheEntry {
  return { ...entry, value: streamFromBuffer(value) }
}

function logError(message: string, error: unknown) {
  console.error(`[next-cache-s3] ${message}:`, error)
}
