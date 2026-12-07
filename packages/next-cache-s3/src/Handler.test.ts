import type { CacheEntry } from 'next/dist/server/lib/cache-handlers/types.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHandler, type CreateHandlerOptions } from './createHandler.js'
import type { Handler } from './Handler.js'
import { MemoryStorage } from './testing/MemoryStorage.js'
import { decode } from './utils/compress.js'
import { streamFromBuffer, streamToBuffer } from './utils/streams.js'

const SECOND = 1000
const DAY = 24 * 60 * 60 * SECOND

// The `expire` of the `default` cacheLife profile.
// @see https://github.com/vercel/next.js/blob/v16.4.6/packages/next/src/lib/constants.ts
const INFINITE_CACHE = 0xfffffffe

type EntryOverrides = Partial<Omit<CacheEntry, 'value'>> & { value?: string }

function cacheEntry({
  value = 'value',
  ...overrides
}: EntryOverrides = {}): Promise<CacheEntry> {
  return Promise.resolve({
    value: streamFromBuffer(Buffer.from(value)),
    tags: [],
    stale: 0,
    timestamp: Date.now(),
    revalidate: 60,
    expire: 300,
    ...overrides,
  })
}

async function read(handler: Handler, key = 'key') {
  const entry = await handler.get(key)
  if (!entry) return undefined
  const value = (await streamToBuffer(entry.value)).toString('utf-8')
  return { ...entry, value }
}

function setup(options: Partial<CreateHandlerOptions> = {}) {
  const storage = new MemoryStorage()
  const handler = createHandler({
    name: 'default',
    storage,
    buildId: '1',
    ...options,
  })
  return { storage, handler }
}

/**
 * A handler over the same data with its own storage object, so it shares
 * neither the LRU nor the in-memory manifest, like another server.
 */
function otherInstance(
  storage: MemoryStorage,
  options: Partial<CreateHandlerOptions> = {}
) {
  const otherStorage = new MemoryStorage()
  otherStorage.data = storage.data
  return createHandler({
    name: 'default',
    storage: otherStorage,
    buildId: '1',
    memorySize: 0,
    ...options,
  })
}

/** Updates tags from another instance, and lets `handler` see it. */
async function updateTagsElsewhere(
  storage: MemoryStorage,
  handler: Handler,
  tags: string[],
  durations?: { expire?: number }
) {
  const other = otherInstance(storage)
  await other.refreshTags()
  await other.updateTags(tags, durations)
  await vi.advanceTimersByTimeAsync(0) // Runs the scheduled manifest write.
  vi.advanceTimersByTime(10 * SECOND) // Ages the handler's loaded manifest.
  await handler.refreshTags()
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// Binary bytes catch an encoding that only works for text.
it.each([{}, { readableKeys: true, readableData: true }])(
  'reads back what another instance wrote, until expire, with %o',
  async (options) => {
    const { storage, handler } = setup(options)
    const bytes = Buffer.from([0, 1, 2, 253, 254, 255])
    await handler.set(
      'key',
      cacheEntry().then((e) => ({ ...e, value: streamFromBuffer(bytes) }))
    )
    const other = otherInstance(storage, options)

    vi.advanceTimersByTime(61 * SECOND)
    const entry = await other.get('key')
    expect(await streamToBuffer(entry!.value)).toEqual(bytes)
    expect(entry).toMatchObject({ revalidate: 60, expire: 300 })

    vi.advanceTimersByTime(240 * SECOND)
    expect(await other.get('key')).toBeUndefined()
  }
)

it('stores UTF-8 Buffers as text', async () => {
  const { storage, handler } = setup()
  const value = '0:{"title":"Привет"}\n'
  await handler.set('key', cacheEntry({ value }))

  const [body] = storage.data.values()
  expect(JSON.parse(await decode(body!)).value.data).toBe(value)
  expect(await read(otherInstance(storage))).toMatchObject({
    value,
  })
})

it('stores RSC rows as parsed JSON with readableData, losslessly', async () => {
  const { storage, handler } = setup({ readableData: true })
  // A text row spanning lines, a hint, and JSON that doesn't re-serialize the
  // same (`1.0`), which must all come back byte for byte.
  const value =
    '0:"$@1"\n1:{"title":"Hi","n":[1.0,2]}\n2:T6,a\nb:c\n:HL["/a.css","style"]\n3:{"ok":true}\n'
  await handler.set('key', cacheEntry({ value }))

  const [body] = storage.data.values()
  expect(JSON.parse(body!.toString()).value.data).toContainEqual([
    '3',
    { ok: true },
  ])
  expect(
    await read(otherInstance(storage, { readableData: true }))
  ).toMatchObject({
    value,
  })
})

it('gives every get waiting on a set the whole value', async () => {
  const { handler } = setup({ memorySize: 0 })
  let resolve!: (entry: CacheEntry) => void
  const setting = handler.set('key', new Promise((r) => (resolve = r)))
  const gets = [read(handler), read(handler)]

  resolve(await cacheEntry())
  await setting

  for (const get of await Promise.all(gets)) {
    expect(get).toMatchObject({ value: 'value' })
  }
})

describe('tags', () => {
  let storage: MemoryStorage
  let handler: Handler

  beforeEach(async () => {
    ;({ storage, handler } = setup())
    await handler.refreshTags()
    await handler.set(
      'key',
      cacheEntry({ tags: ['post'], expire: INFINITE_CACHE })
    )
  })

  it('misses once another instance expires a tag, until stored again', async () => {
    await updateTagsElsewhere(storage, handler, ['post'])
    expect(await read(handler)).toBeUndefined()

    vi.advanceTimersByTime(SECOND)
    await handler.set('key', cacheEntry({ tags: ['post'], value: 'new' }))
    expect(await read(handler)).toMatchObject({ value: 'new', revalidate: 60 })
  })

  // `revalidate: -1` makes the wrapper serve the entry while it regenerates it.
  it('marks an entry for regeneration once a tag is stale', async () => {
    await updateTagsElsewhere(storage, handler, ['post'], {})
    expect(await read(handler)).toMatchObject({ revalidate: -1 })
  })

  // Tags are evicted from the manifest after the retention, so an entry
  // created before its tag expired would otherwise become valid again.
  it('never lets an evicted tag revive an entry', async () => {
    ;({ storage, handler } = setup({ tags: { retentionMs: 7 * DAY } }))
    await handler.refreshTags()
    await handler.set(
      'key',
      cacheEntry({ tags: ['post'], expire: INFINITE_CACHE })
    )
    await updateTagsElsewhere(storage, handler, ['post'])

    vi.advanceTimersByTime(8 * DAY)
    await handler.refreshTags()

    expect(handler.tags).not.toHaveProperty('post')
    expect(await read(handler)).toBeUndefined()
  })
})

// Next derives "soft" tags from the route of each request, `revalidatePath`
// expires them, and Next discards entries created before `getExpiration`.
describe('soft tags (getExpiration)', () => {
  const softTags = ['_N_T_/layout', '_N_T_/blog/hello']

  it('is the latest expiry among the tags', async () => {
    const { storage, handler } = setup()
    await updateTagsElsewhere(storage, handler, ['_N_T_/blog/hello'])
    const latest = Date.now()
    await updateTagsElsewhere(storage, handler, ['_N_T_/layout'])

    expect(await handler.getExpiration(softTags)).toBe(latest)
  })

  // Returning a future expiry would make Next discard every entry
  // regenerated before it, so every request would render.
  it('ignores an expiry until it passes', async () => {
    const { handler } = setup()
    const revalidatedAt = Date.now()
    await handler.updateTags(['_N_T_/blog/hello'], { expire: 60 })
    await handler.refreshTags()

    expect(await handler.getExpiration(softTags)).toBe(0)

    vi.advanceTimersByTime(60 * SECOND)
    expect(await handler.getExpiration(softTags)).toBe(
      revalidatedAt + 60 * SECOND
    )
  })
})

// Next rethrows handler errors, so a throwing handler fails the request.
describe('failing open', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('treats storage errors as misses', async () => {
    const { storage, handler } = setup({ memorySize: 0 })
    storage.put.mockRejectedValueOnce(new Error('network'))
    storage.get.mockRejectedValueOnce(new Error('network'))

    await expect(handler.set('key', cacheEntry())).resolves.toBeUndefined()
    expect(await handler.get('key')).toBeUndefined()
  })

  it('keeps the last manifest when a refresh fails', async () => {
    const { storage, handler } = setup()
    await handler.refreshTags()
    await handler.set('key', cacheEntry({ tags: ['post'] }))
    await handler.updateTags(['post'])
    await handler.refreshTags()

    vi.advanceTimersByTime(10 * SECOND)
    storage.get.mockRejectedValueOnce(new Error('network'))
    await expect(handler.refreshTags()).resolves.toBeUndefined()

    expect(await read(handler)).toBeUndefined()
  })

  it('stores nothing when the render fails partway', async () => {
    const { storage, handler } = setup()
    const value = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from('partial'))
        controller.error(new Error('render failed'))
      },
    })
    const setting = handler.set(
      'key',
      cacheEntry().then((e) => ({ ...e, value }))
    )
    const getting = handler.get('key')

    await expect(setting).resolves.toBeUndefined()
    await expect(getting).resolves.toBeUndefined()
    expect(storage.put).not.toHaveBeenCalled()
  })
})

it('keeps memory-only entries out of storage, honoring shared tags', async () => {
  const { storage, handler } = setup({ memoryOnly: true })
  await handler.refreshTags()
  await handler.set('key', cacheEntry({ tags: ['post'] }))

  expect(await read(handler)).toMatchObject({ value: 'value' })
  expect(storage.data.size).toBe(0)

  await updateTagsElsewhere(storage, handler, ['post'])
  expect(await read(handler)).toBeUndefined()
})

it('rechecks storage for an entry invalidated in the LRU', async () => {
  const { storage, handler } = setup()
  await handler.refreshTags()
  await handler.set('key', cacheEntry({ tags: ['post'] }))
  await updateTagsElsewhere(storage, handler, ['post'])

  // Storage still has the outdated copy this handler wrote.
  expect(await read(handler)).toBeUndefined()

  await otherInstance(storage).set(
    'key',
    cacheEntry({ tags: ['post'], value: 'new' })
  )
  expect(await read(handler)).toMatchObject({ value: 'new', revalidate: 60 })
})
