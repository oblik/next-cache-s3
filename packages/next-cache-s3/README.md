# next-cache-s3

A [`cacheHandlers`](https://nextjs.org/docs/app/api-reference/config/next-config-js/cacheHandlers) implementation for Next.js 16 [`use cache`](https://nextjs.org/docs/app/api-reference/directives/use-cache), backed by S3, plus a [`cacheHandler`](https://nextjs.org/docs/app/api-reference/config/next-config-js/incrementalCacheHandlerPath) for the route cache. Built for apps that run several server instances against one shared bucket.

- In-memory LRU in front of S3
- `revalidateTag`, `updateTag` and `revalidatePath` apply across instances through a shared tags manifest, written with S3 conditional writes
- Storage errors are cache misses, never failed requests
- A filesystem backend with the same semantics, for local use

## Install

```sh
npm install next-cache-s3 @aws-sdk/client-s3
```

Requires Next.js 16 and `@aws-sdk/client-s3` 3.700.0 or later, since older versions silently drop conditional writes.

## Usage

Next loads cache handlers as plain JS files, so create one per handler, plus a module with the storage that they all share:

```js
// cache-handlers/storage.mjs
import { FsStorage, S3Storage } from 'next-cache-s3'

export const storage = process.env.CACHE_BUCKET
  ? new S3Storage({ bucket: process.env.CACHE_BUCKET, region: 'eu-west-1' })
  : new FsStorage({ dir: '.next/cache/handler' })
```

```js
// cache-handlers/default.mjs
import { createHandler } from 'next-cache-s3'
import { storage } from './storage.mjs'

export default createHandler({ name: 'default', storage })
```

```ts
// next.config.ts
const nextConfig = {
  cacheComponents: true,
  cacheHandlers: {
    default: require.resolve('./cache-handlers/default.mjs'),
  },
}
```

Handlers sharing a storage instance also share one tags manifest in memory, so create the storage once rather than in each handler file.

## Options

`createHandler(options)`:

| Option | Default | Description |
| --- | --- | --- |
| `name` |  | Namespaces the handler's entries. Use its `cacheHandlers` key. |
| `storage` |  | `S3Storage`, `FsStorage` or your own `HandlerStorage`. |
| `buildId` | from Next | Only a workaround, in case a Next release breaks reading it. |
| `lruSize` | 50 MB | In-memory LRU size in bytes. `0` disables it. |
| `persist` | `true` | `false` keeps entries in the LRU only. See [Memory-only handlers](#memory-only-handlers). |
| `compress` | `false` | Brotli-compresses entries in storage. |
| `readableKeys` | `false` | Paths show the source file and arguments instead of a hash. Arguments end up in object names, e.g. in bucket listings and access logs. |
| `readableData` | `false` | Stores entries as indented JSON with the key and the RSC rows parsed, so they can be inspected while debugging locally. It doubles their size, and only works without `compress`, which would make them unreadable as text. |
| `tags` | see below | Tags manifest timings, applied by the first handler created for a storage instance. |
| `sticky` | `false` | Experimental. Keeps entries across builds, but keys still differ between machines. |

`tags`:

| Option | Default | Description |
| --- | --- | --- |
| `staleMs` | 500 | How long the manifest is used before it's refreshed in the background. |
| `expireMs` | 1000 | How long the manifest is used at all, before a refresh blocks. |
| `retentionMs` | 30 days | How long expired tags are kept. Entries older than this are a miss, so it caps `cacheLife`. |

`new S3Storage({ bucket, region?, prefix?, client?, timeoutMs? })`:

- `prefix` lets several apps share a bucket.
- `client` takes a preconfigured `S3Client`, e.g. for an S3-compatible endpoint that supports conditional writes.
- `timeoutMs` (default 2000) is the deadline for each get or put, after which it becomes a cache miss or a skipped write. S3 normally answers in tens of milliseconds, so a cache read taking seconds has already failed, while 2 s still covers a cold start and one retry.

Set `NEXT_CACHE_S3_DEBUG=true` to log handler activity.

### Memory-only handlers

For cheap loaders that aren't worth a storage round trip, register a second handler with `persist: false`. Its entries never leave the LRU, but `revalidateTag` from any instance still applies to them. It needs an `lruSize`.

```js
// cache-handlers/memory.mjs
export default createHandler({ name: 'memory', storage, persist: false })
```

Then add it to `cacheHandlers` as `memory` and use it with `'use cache: memory'`.

### Route cache

Next stores the HTML and RSC of fully static routes, including ones prerendered on demand, in a separate route cache, along with cached `fetch` responses. Without a `cacheHandler`, each instance keeps it on its own disk, so set one up to share it too:

```js
// cache-handlers/route.mjs
import { createRouteHandler } from 'next-cache-s3'
import { storage } from './storage.mjs'

export default createRouteHandler({ storage })
```

```ts
// next.config.ts
cacheHandler: require.resolve('./cache-handlers/route.mjs'),
```

It takes `storage`, `buildId` (from Next by default), `lruSize`, `compress`, `readableKeys`, `readableData` and `tags`, as above, with `readableKeys` showing the route's pathname or the fetch's URL. Entries carry the tags of every `use cache` function in the render as well as the route's path tags, and `fetch` entries their own tags and the page's, so `revalidateTag` and `revalidatePath` apply to them through the same manifest. Keys are hashed by default, since they hold the whole pathname.

Only routes that are static get stored: a render that reads `cookies()`, `headers()`, `connection()` or uncached data stores an empty shell instead. `export const ensureStatic = 'navigation'` turns those into build errors.

`next build` writes its prerenders to `.next` rather than to the handler, so each prerendered route renders once more at runtime before it's in storage.

### Build-time entries

`next build` stores the entries it renders, e.g. for prerendered route handlers, but it doesn't wait for storage writes before its workers exit, so a slow write can be lost. That only costs a regeneration at runtime, and only matters when the build writes to the same storage production reads.

## S3 setup

- Permissions: `s3:GetObject` and `s3:PutObject` on the objects, and `s3:ListBucket` on the bucket, so that a missing object is a 404 rather than a 403.
- Entries are stored under `build/<build ID>/` and never deleted, so add a lifecycle rule that expires that prefix after a while.

## License

MIT
