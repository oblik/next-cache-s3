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
| `storage` |  | `S3Storage`, `FsStorage` or your own `HandlerStorage`. Pass the same instance to every handler, so they share one tags manifest in memory. |
| `buildId` | from Next | Only a workaround, in case a Next release breaks reading it. |
| `memorySize` | 50 MB | Size in bytes of the in-memory LRU in front of storage, per instance. Its hits are still checked against the shared tags. `0` disables it. |
| `memoryOnly` | `false` | Keeps entries in memory only, for cheap loaders. See [Memory-only handlers](#memory-only-handlers). |
| `compress` | `false` | Brotli-compresses entries in storage, trading CPU on storage reads and writes for smaller objects. |
| `readableKeys` | `false` | Paths show the source file and arguments (or, in the route cache, the pathname or URL) instead of a hash, for browsing storage while debugging. Arguments end up in object names, e.g. in bucket listings and access logs. |
| `readableData` | `false` | Stores entries as indented JSON with the key and the RSC rows parsed, so they can be read while debugging locally. Doubles their size, and is pointless with `compress`. |
| `tags` | see below | Tags manifest timings, applied by the first handler created for a storage instance. |
| `sticky` | `false` | Experimental. Keeps entries across deploys for a warm start, but keys still differ between build machines. |

`tags`:

| Option | Default | Description |
| --- | --- | --- |
| `staleMs` | 500 | How long a copy of the manifest is used before it's refreshed in the background. Other instances' revalidations apply within about this long. |
| `expireMs` | 1000 | How long a copy is used at all, e.g. after an idle period, before a request waits for a fresh one. |
| `retentionMs` | 30 days | How long expired tags are kept. Entries older than this are a miss, so it caps `cacheLife`. |

`new S3Storage({ bucket, region?, prefix?, client?, timeoutMs? })`:

- `prefix` lets several apps share a bucket.
- `client` takes a preconfigured `S3Client`, e.g. for an S3-compatible endpoint that supports conditional writes.
- `timeoutMs` (default 2000) is the deadline for each get or put, after which it becomes a cache miss or a skipped write. S3 normally answers in tens of milliseconds, so a cache read taking seconds has already failed, while 2 s still covers a cold start and one retry.

Set `NEXT_CACHE_S3_DEBUG=true` to log handler activity.

### Memory-only handlers

For cheap loaders that aren't worth a storage round trip, register a second handler with `memoryOnly: true`. Its entries never leave the LRU, but `revalidateTag` from any instance still applies to them. It needs a `memorySize`.

```js
// cache-handlers/memory.mjs
export default createHandler({ name: 'memory', storage, memoryOnly: true })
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

It takes the same options as `createHandler`, except `name`, `memoryOnly` and `sticky`. Entries carry the tags of every `use cache` function in the render as well as the route's path tags, and `fetch` entries their own tags and the page's, so `revalidateTag` and `revalidatePath` apply to them through the same manifest. Keys are hashed by default, since they hold the whole pathname.

Only routes that are static get stored: a render that reads `cookies()`, `headers()`, `connection()` or uncached data stores an empty shell instead. `export const ensureStatic = 'navigation'` turns those into build errors.

`next build` writes its prerenders to `.next` rather than to the handler, so each prerendered route renders once more at runtime before it's in storage.

### Build-time entries

`next build` stores the entries it renders, e.g. for prerendered route handlers, but it doesn't wait for storage writes before its workers exit, so a slow write can be lost. That only costs a regeneration at runtime, and only matters when the build writes to the same storage production reads.

## S3 setup

- Permissions: `s3:GetObject` and `s3:PutObject` on the objects, and `s3:ListBucket` on the bucket, so that a missing object is a 404 rather than a 403.
- Entries are stored under `build/<build ID>/` and never deleted, so add a lifecycle rule that expires that prefix after a while.

## License

MIT
