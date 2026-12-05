import { Handler } from './Handler.js'
import {
  defaultTagsManagerOptions,
  TagsManager,
  type TagsManagerOptions,
} from './TagsManager.js'
import type { HandlerStorage } from './types.js'

export interface CreateHandlerOptions {
  /** Namespaces the handler's entries in storage. Use the `cacheHandlers` key. */
  name: string
  /**
   * Handlers that share a storage **instance** also share one tags manifest
   * in memory, so a `revalidateTag` writes it once. Create the storage in a
   * module that all handler files import, rather than once per handler file.
   */
  storage: HandlerStorage
  /**
   * Defaults to the build ID Next renders with, read from its internals on
   * each call. Only needed as a workaround if a Next release breaks that.
   */
  buildId?: string
  /**
   * In-memory LRU size in bytes, in front of storage. `0` disables it, which
   * isn't allowed with `persist: false`.
   */
  lruSize?: number
  /**
   * `false` keeps entries only in the LRU, for cheap loaders not worth a
   * storage round trip. Tags are still shared through `storage`, so
   * `revalidateTag` still reaches every instance.
   */
  persist?: boolean
  /**
   * Reads an entry from storage when its LRU copy is no longer valid, since
   * another instance may have stored a fresh one in the meantime.
   */
  recheck?: boolean
  /**
   * Keeps entries across builds by leaving the build ID out of storage keys.
   * @experimental Keys still differ between build machines.
   */
  sticky?: boolean
  /** Brotli-compresses entries in storage. */
  compress?: boolean
  /** Stores Buffers as base64 instead of number arrays in JSON. */
  base64?: boolean
  /**
   * Stores entries under paths that show their source file and arguments
   * rather than a hash. Arguments end up in object names. Changes storage
   * keys, so every instance must agree on it.
   */
  readableKeys?: boolean
  /**
   * Stores entries as indented JSON with the key and the RSC rows parsed, for
   * inspecting them. Pointless with `compress`; supersedes `base64`.
   */
  readableData?: boolean
  /**
   * Tags manifest timings. Applied by the first handler created for a storage
   * instance, since the manifest is shared.
   */
  tags?: Partial<TagsManagerOptions>
}

// Same as Next's `cacheMaxMemorySize` default.
const DEFAULT_LRU_SIZE = 50 * 1024 * 1024

// Keyed by storage, so that handlers sharing a storage instance share the
// manifest too, without the module having to hold a single global manager.
const tagsManagers = new WeakMap<HandlerStorage, TagsManager>()

export function createHandler(options: CreateHandlerOptions): Handler {
  const { storage, persist = true, lruSize = DEFAULT_LRU_SIZE } = options

  if (!persist && !lruSize) {
    throw new Error('next-cache-s3: `persist: false` needs an `lruSize`')
  }

  let tagsManager = tagsManagers.get(storage)
  if (!tagsManager) {
    tagsManager = new TagsManager(storage, {
      ...defaultTagsManagerOptions,
      ...options.tags,
    })
    tagsManagers.set(storage, tagsManager)
  }

  return new Handler(storage, tagsManager, {
    name: options.name,
    buildId: options.buildId,
    lruSize,
    sticky: options.sticky ?? false,
    compress: options.compress ?? false,
    base64: options.base64 ?? false,
    readableKeys: options.readableKeys ?? false,
    readableData: options.readableData ?? false,
    persist,
    recheck: options.recheck ?? true,
  })
}
