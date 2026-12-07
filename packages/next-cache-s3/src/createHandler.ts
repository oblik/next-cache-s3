import { Handler } from './Handler.js'
import { RouteHandler, routeHandlerClass } from './RouteHandler.js'
import {
  defaultTagsManagerOptions,
  TagsManager,
  type TagsManagerOptions,
} from './TagsManager.js'
import type { HandlerStorage } from './types.js'

/** Options shared by {@link createHandler} and {@link createRouteHandler}. */
export interface BaseHandlerOptions {
  /**
   * Where entries and the tags manifest live: `S3Storage` in production,
   * `FsStorage` locally, or your own `HandlerStorage`.
   *
   * Pass the same **instance** to every handler, created in a module they all
   * import. Handlers sharing an instance share one tags manifest in memory, so
   * a `revalidateTag` reads and writes it once instead of once per handler.
   */
  storage: HandlerStorage
  /**
   * Prefixes storage keys, so a deploy never serves entries rendered by an
   * older build. Leave it unset unless a Next release breaks reading it.
   * @default the build ID Next is running with
   */
  buildId?: string
  /**
   * Size in bytes of the in-memory LRU cache in front of storage, per
   * instance. Hits skip the storage round trip and deserialization, and are
   * still checked against the shared tags, so they're as fresh as storage.
   *
   * Lower it if the server is short on memory. `0` disables it, e.g. to
   * debug storage behavior.
   * @default 52_428_800 (50 MB), like Next's `cacheMaxMemorySize`
   */
  memorySize?: number
  /**
   * Stores entries under readable paths instead of hashes: the function's
   * source file and arguments for `use cache` entries, the pathname or URL
   * for route and `fetch` entries. Handy for browsing a bucket while
   * debugging, but those values end up in object names, bucket listings and
   * access logs. Changes storage keys, so all instances must agree on it.
   * @default false
   */
  readableKeys?: boolean
  /**
   * Stores entries as indented JSON with the RSC rows parsed, so they can be
   * read while debugging locally, e.g. with `FsStorage`. Entries are otherwise
   * Brotli-compressed, so this makes them several times larger.
   * @default false
   */
  readableData?: boolean
  /**
   * Timings of the shared tags manifest. Only the first handler created for a
   * storage instance applies them, since they share the manifest.
   */
  tags?: Partial<TagsManagerOptions>
}

export interface CreateHandlerOptions extends BaseHandlerOptions {
  /**
   * Namespaces the handler's entries in storage. Use its `cacheHandlers` key,
   * e.g. `default` or `remote`.
   */
  name: string
  /**
   * Keeps entries only in memory, never in storage. For cheap loaders that
   * aren't worth a storage round trip, registered as a second handler and
   * used with `'use cache: <name>'`. `revalidateTag` still reaches them on
   * every instance through the shared tags. Needs a `memorySize`.
   * @default false
   */
  memoryOnly?: boolean
  /**
   * Keeps entries across deploys, so a new build starts with a warm cache.
   * Builds on Next's `experimental.durableUseCacheEntries` (Next 16.5+, on by
   * default in Turbopack production builds), which keys entries by a hash of
   * the function's code, the Next version and the env vars it reads instead of
   * by build, so an entry is reused only by builds that would produce the same
   * one. Entries Next keys by build, e.g. in webpack builds or `next dev`,
   * stay per build. Throws on older Next versions, on the first entry.
   * @experimental Like the Next feature it relies on. The e2e tests check
   * that Next still makes durable keys, so run them on every Next upgrade.
   * @default false
   */
  sticky?: boolean
}

// Same as Next's `cacheMaxMemorySize` default.
const DEFAULT_MEMORY_SIZE = 50 * 1024 * 1024

// Keyed by storage, so that handlers sharing a storage instance share the
// manifest too, without the module having to hold a single global manager.
const tagsManagers = new WeakMap<HandlerStorage, TagsManager>()

export function createHandler(options: CreateHandlerOptions): Handler {
  const {
    storage,
    memoryOnly = false,
    memorySize = DEFAULT_MEMORY_SIZE,
  } = options

  if (memoryOnly && !memorySize) {
    throw new Error('next-cache-s3: `memoryOnly` needs a `memorySize`')
  }

  return new Handler(storage, tagsManagerFor(storage, options.tags), {
    name: options.name,
    buildId: options.buildId,
    memorySize,
    sticky: options.sticky ?? false,
    readableKeys: options.readableKeys ?? false,
    readableData: options.readableData ?? false,
    memoryOnly,
  })
}

export type CreateRouteHandlerOptions = BaseHandlerOptions

/**
 * Creates a class to export from the file that the `cacheHandler` option
 * points to. It stores Next's route cache, the HTML and RSC of prerendered
 * routes and cached `fetch` responses, with tags shared through the same
 * manifest as `createHandler`'s.
 */
export function createRouteHandler(options: CreateRouteHandlerOptions) {
  const { storage } = options
  const handler = new RouteHandler(
    storage,
    tagsManagerFor(storage, options.tags),
    {
      buildId: options.buildId,
      memorySize: options.memorySize ?? DEFAULT_MEMORY_SIZE,
      readableKeys: options.readableKeys ?? false,
      readableData: options.readableData ?? false,
    }
  )
  return routeHandlerClass(handler)
}

function tagsManagerFor(
  storage: HandlerStorage,
  options?: Partial<TagsManagerOptions>
): TagsManager {
  let tagsManager = tagsManagers.get(storage)
  if (!tagsManager) {
    tagsManager = new TagsManager(storage, {
      ...defaultTagsManagerOptions,
      ...options,
    })
    tagsManagers.set(storage, tagsManager)
  }
  return tagsManager
}
