import type { IncrementalCacheValue } from 'next/dist/server/response-cache/types.js'
import v8 from 'node:v8'
import vm from 'node:vm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  createRouteHandler,
  type CreateRouteHandlerOptions,
} from './createHandler.js'
import { MemoryStorage } from './testing/MemoryStorage.js'

const SECOND = 1000

const cacheControl = { revalidate: 60, expire: 300 }

// Fetch entries' tags come in the context, and their soft tags and the fetch's
// `revalidate` on `get`.
const fetched = {
  kind: 'FETCH',
  data: { headers: {}, body: 'e30=', status: 200, url: '/api' },
  revalidate: 60,
} as unknown as IncrementalCacheValue
const fetchCtx = { softTags: ['_N_T_/page'], revalidate: 60 }

const page = {
  kind: 'APP_PAGE',
  html: '<p>hi</p>',
  rscData: Buffer.from([0, 1, 2, 253, 254, 255]),
  headers: { 'x-next-cache-tags': '_N_T_/layout,_N_T_/page,post' },
  postponed: undefined,
  status: 200,
  segmentData: new Map([['/_tree', Buffer.from([255, 0])]]),
} as unknown as IncrementalCacheValue

/**
 * Like `createRouteHandler` in another server: its own storage object, so it
 * shares neither the LRU nor the in-memory manifest.
 */
function instance(
  data: Map<string, Buffer>,
  {
    readable,
    ...options
  }: Partial<CreateRouteHandlerOptions> & { readable?: boolean } = {}
) {
  const storage = new MemoryStorage(readable)
  storage.data = data
  const Class = createRouteHandler({ storage, buildId: '1', ...options })
  return new Class({ revalidatedTags: [], _requestHeaders: {} })
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it.each([{}, { readable: true }])(
  'reads back a page another instance wrote, with %o',
  async (options) => {
    const data = new Map<string, Buffer>()
    await instance(data, options).set('/post', page, { cacheControl })

    expect(await instance(data, options).get('/post')).toEqual({
      lastModified: Date.now(),
      cacheControl,
      value: page,
    })
  }
)

// Measures the process rather than the LRU's own count, which is what was
// wrong: entries were once counted by their compressed size, a twentieth of
// what they hold, so `memorySize` bounded nothing.
it('keeps what it holds in memory within `memorySize`', async () => {
  vi.useRealTimers()
  v8.setFlagsFromString('--expose-gc')
  const gc = vm.runInNewContext('gc') as () => void
  const held = async () => {
    // Freed Buffers only leave `external` a moment after the collection.
    gc()
    await new Promise((resolve) => setTimeout(resolve, 100))
    gc()
    const { heapUsed, external } = process.memoryUsage()
    return heapUsed + external
  }

  const MB = 1024 * 1024
  const memorySize = 64 * MB
  const handler = instance(new Map(), { memorySize })
  const before = await held()

  // 300 MB of pages shaped like real ones, which compress to almost nothing.
  for (let i = 0; i < 150; i++) {
    const big = {
      ...page,
      html: '€' + 'a'.repeat(MB / 2),
      rscData: Buffer.alloc(MB / 2),
      segmentData: new Map([['/_tree', Buffer.alloc(MB / 2)]]),
    } as unknown as IncrementalCacheValue
    await handler.set(`/${i}`, big, {})
  }

  const grew = (await held()) - before
  expect(grew).toBeLessThan(memorySize * 1.2)
  // Otherwise the LRU isn't filling up and the line above proves nothing.
  expect(grew).toBeGreaterThan(memorySize * 0.8)
}, 30_000) // Compressing 300 MB takes a few seconds.

it("follows another instance's revalidateTag: stale, then expired", async () => {
  const data = new Map<string, Buffer>()
  const handler = instance(data)
  await handler.set('/post', page, { cacheControl })
  await handler.set('fetch', fetched, { tags: ['post'] })
  await handler.get('/post') // Loads the manifest.

  const other = instance(data)
  await other.revalidateTag('post', {})
  await vi.advanceTimersByTimeAsync(10 * SECOND) // Writes and ages manifests.
  await handler.get('/post') // Refreshes the manifest in the background.
  await vi.advanceTimersByTimeAsync(0)
  expect(await handler.get('/post')).toMatchObject({
    cacheControl: { revalidate: 1, expire: 300 },
  })
  // Next works out a fetch's staleness from its age, not `cacheControl`.
  const stale = await handler.get('fetch', fetchCtx)
  expect(stale!.lastModified).toBeLessThan(Date.now() - 60 * SECOND)

  await other.revalidateTag('_N_T_/page')
  await vi.advanceTimersByTimeAsync(10 * SECOND)
  await handler.get('/post')
  await vi.advanceTimersByTimeAsync(0)
  expect(await handler.get('/post')).toBeNull()
  expect(await handler.get('fetch', fetchCtx)).toBeNull()
})
