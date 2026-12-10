import type { HandlerStorage } from './types.js'
import { createLogger } from './utils/debug.js'

export interface TagsManifest {
  [tagName: string]: Readonly<{
    /** Timestamp at which the resource tagged with this tag becomes expired. */
    expiresAt?: number

    /** Timestamp at which the resource tagged with this tag becomes stale. */
    stalesAt?: number
  }>
}

/**
 * Each instance keeps a copy of the tags manifest and rereads it from storage
 * to pick up other instances' revalidations. These trade how soon they're
 * seen for how often storage is read.
 */
export interface TagsManagerOptions {
  /**
   * How long a copy is used before a request triggers a background refresh.
   * Under traffic, other instances' revalidations apply within about this
   * long, at the cost of one storage read per `staleMs` per instance.
   * @default 500
   */
  staleMs: number
  /**
   * How long a copy is used at all. Past this, e.g. after an idle period, a
   * request waits for a fresh read, so it never serves entries against a
   * long-outdated copy.
   * @default 1000
   */
  expireMs: number
  /**
   * How long a revalidated tag stays in the manifest, which keeps it from
   * growing forever. Entries older than this are a miss, since their tags
   * may no longer be in the manifest to invalidate them, so it caps
   * `cacheLife`'s `expire`. `Infinity` keeps tags forever.
   * @default 2_592_000_000 (30 days)
   */
  retentionMs: number
}

// Low, so that invalidations from other instances apply almost immediately. The
// cost is a manifest read about every `staleMs` under traffic, and a blocking
// read on the first request after `expireMs` without traffic.
export const defaultTagsManagerOptions: TagsManagerOptions = {
  staleMs: 500,
  expireMs: 1000,
  retentionMs: 30 * 24 * 60 * 60 * 1000,
}

// Tags are evicted this long after `retentionMs`, while entries are capped at
// exactly `retentionMs`. Otherwise an instance whose clock runs ahead could
// evict a tag while another instance still serves an entry created before it.
const EVICTION_MARGIN_MS = 60 * 1000

const MANIFEST_KEY = 'tags-manifest.json'

// Each failed attempt means another instance wrote the manifest in between, so
// running out takes sustained contention. The updates aren't dropped then, but
// written along with the next update or after the next read.
const MAX_WRITE_ATTEMPTS = 5
const WRITE_BACKOFF_MS = 50

/** A `revalidateTag`, `updateTag` or `revalidatePath` call. */
export interface TagsUpdate {
  tags: string[]
  durations?: { expire?: number }
  at: number
}

interface StoredManifest {
  manifest: TagsManifest
  etag: string
}

/**
 * Keeps one copy of the tags manifest that all instances share in storage.
 * Local updates are queued and replayed on top of the stored manifest, instead
 * of being merged into a copy of it, so that when another instance writes in
 * between, its changes and ours both end up in storage, as if the two writes
 * had happened one after the other.
 */
export class TagsManager {
  protected log = createLogger('TagsManager')

  /** What's in storage as of the last read or write; `null` if nothing. */
  protected stored?: StoredManifest | null
  /** Updates not written to storage yet. */
  protected pending: TagsUpdate[] = []
  /** `stored` with `pending` applied and old tags evicted. */
  protected manifest: Readonly<TagsManifest> = {}
  protected loadedAt?: number

  protected readPromise?: Promise<void>
  protected writePromise?: Promise<void>
  protected writeAgain = false

  constructor(
    protected storage: HandlerStorage,
    protected options: TagsManagerOptions
  ) {}

  /** Entries older than this are a miss, see `retentionMs`. */
  get maxEntryAgeMs() {
    return this.options.retentionMs
  }

  async getTags(): Promise<Readonly<TagsManifest>> {
    if (this.loadedAt === undefined) {
      await this.load()
      return this.manifest
    }

    const now = Date.now()

    if (now < this.loadedAt + this.options.staleMs) return this.manifest

    if (now < this.loadedAt + this.options.expireMs) {
      this.load().catch((error) => this.log?.('background read failed', error))
      return this.manifest
    }

    await this.load()
    return this.manifest
  }

  /**
   * Applies the update to the in-memory manifest right away, and writes it to
   * storage at the end of the call stack.
   */
  updateTags(tags: string[], durations?: { expire?: number }) {
    this.pending.push({ tags, durations, at: Date.now() })
    this.rebuild()
    this.scheduleWrite()
  }

  protected load(): Promise<void> {
    this.readPromise ??= this.read().finally(() => {
      this.readPromise = undefined
    })
    return this.readPromise
  }

  protected async read() {
    this.log?.('fetching manifest')
    const object = await this.storage.get(MANIFEST_KEY)
    this.loadedAt = Date.now()
    this.stored = object && {
      manifest: JSON.parse(object.body.toString('utf-8')),
      etag: object.etag,
    }
    this.rebuild()

    // A previous write failed.
    if (this.pending.length && !this.writePromise) this.scheduleWrite()
  }

  protected rebuild() {
    this.manifest = this.build(this.stored?.manifest)
  }

  protected build(stored: TagsManifest = {}): TagsManifest {
    const manifest = { ...stored }
    for (const update of this.pending) applyUpdate(manifest, update)

    const now = Date.now()
    const evictAfterMs = this.options.retentionMs + EVICTION_MARGIN_MS

    for (const tagName in manifest) {
      const tag = manifest[tagName]
      const msSinceStaled = tag.stalesAt ? now - tag.stalesAt : Infinity
      const msSinceExpired = tag.expiresAt ? now - tag.expiresAt : Infinity
      if (msSinceStaled >= evictAfterMs && msSinceExpired >= evictAfterMs) {
        this.log?.(`evicting tag from manifest: ${tagName}`)
        delete manifest[tagName]
      }
    }

    return manifest
  }

  /**
   * Next calls `updateTags` on every handler, so this makes it one write
   * rather than one per handler.
   */
  protected scheduleWrite() {
    this.scheduledTimer ??= setTimeout(() => {
      this.scheduledTimer = undefined
      this.write()
    }, 0)
  }

  protected scheduledTimer?: NodeJS.Timeout

  /** Runs one write at a time, and another after it if one was requested. */
  protected write() {
    if (this.writePromise) {
      this.writeAgain = true
      return
    }

    this.writePromise = this.tryWrite()
      .catch((error) => {
        // Not thrown, since nothing awaits the write and a failure would crash
        // the process. The pending updates are kept and written later.
        console.error('[next-cache-s3] failed to write tags manifest:', error)
      })
      .finally(() => {
        this.writePromise = undefined
        if (this.writeAgain) {
          this.writeAgain = false
          this.write()
        }
      })
  }

  protected async tryWrite() {
    for (let attempt = 1; ; attempt++) {
      if (this.stored === undefined) await this.load()
      const stored = this.stored
      if (stored === undefined) throw new Error('manifest could not be read')

      const written = this.pending.length
      if (!written) return
      const manifest = this.build(stored?.manifest)

      this.log?.('writing manifest')
      const body = Buffer.from(
        JSON.stringify(manifest, null, this.storage.readable ? 2 : undefined),
        'utf-8'
      )
      const result = await this.storage.put(
        MANIFEST_KEY,
        body,
        stored ? { ifMatch: stored.etag } : { ifNoneMatch: '*' }
      )

      if (result !== 'precondition-failed') {
        this.stored = { manifest, etag: result.etag }
        this.loadedAt = Date.now()
        // Updates made during the write stay pending for the next one.
        this.pending.splice(0, written)
        this.rebuild()
        return
      }

      if (attempt === MAX_WRITE_ATTEMPTS) {
        throw new Error(`gave up after ${attempt} conflicting writes`)
      }

      this.log?.(`manifest changed in storage, retrying (attempt ${attempt})`)
      // Jitter keeps instances that conflicted once from conflicting again.
      await sleep(Math.random() * WRITE_BACKOFF_MS * attempt)
      await this.load()
    }
  }
}

/**
 * Whether a `revalidateTag` of one of `tags` since `timestamp`, when the entry
 * was created, has expired the entry or made it stale.
 */
export function tagsState(
  manifest: Readonly<TagsManifest> | undefined,
  tags: readonly string[],
  timestamp: number
): 'expired' | 'stale' | undefined {
  const now = Date.now()
  let stale = false

  for (const tag of tags) {
    const { expiresAt, stalesAt } = manifest?.[tag] ?? {}

    // A future `expiresAt` is a `revalidateTag` with an `expire`, which
    // doesn't apply until then.
    if (expiresAt && timestamp <= expiresAt && expiresAt <= now) {
      return 'expired'
    }

    if (stalesAt && timestamp <= stalesAt) stale = true
  }

  return stale ? 'stale' : undefined
}

/**
 * Mirrors `updateTags` of Next's built-in handler.
 * @see https://github.com/vercel/next.js/blob/v16.4.6/packages/next/src/server/lib/cache-handlers/default.ts
 */
function applyUpdate(manifest: TagsManifest, update: TagsUpdate) {
  for (const tag of update.tags) {
    const newEntry = { ...manifest[tag] }

    if (update.durations) {
      newEntry.stalesAt = update.at

      if (update.durations.expire !== undefined) {
        newEntry.expiresAt = update.at + update.durations.expire * 1000
      }
    } else {
      newEntry.expiresAt = update.at
    }

    // Re-adding moves the tag to the end, keeping the manifest in revalidation
    // order for whoever reads it.
    delete manifest[tag]
    manifest[tag] = newEntry
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
