# next-cache-s3

[![Next latest](https://github.com/oblik/next-cache-s3/actions/workflows/next-latest.yml/badge.svg)](https://github.com/oblik/next-cache-s3/actions/workflows/next-latest.yml)

A shared S3 cache for Next.js 16 [`use cache`](https://nextjs.org/docs/app/api-reference/directives/use-cache) and [Cache Components](https://nextjs.org/docs/app/api-reference/config/next-config-js/cacheComponents), built for apps that run several server instances.

## Why

- **Fresh everywhere, fast.** A `revalidateTag` on one instance reaches every instance in about a second, through one shared tags manifest kept consistent with S3 conditional writes. Stale data is served only when you ask for it.
- **Never fails a request.** A storage error, an unreadable entry or an S3 call slower than 2 s is a cache miss, not an error page.
- **Cheap hits.** An in-memory LRU sits in front of S3 and is still checked against the shared tags, so it's as fresh as storage. Memory-only handlers do the same for loaders that aren't worth a round trip.
- **The route cache too.** Static pages and cached `fetch`es share the bucket and the tags. Next's own check only sees revalidations on the instance that ran them; this one sees them all.
- **Warm deploys.** Sticky handlers keep `use cache` entries across deploys, keyed by a hash of each function's code, so a new build reuses an entry only if it would render the same one.
- **No black box.** With `readableKeys` and `readableData`, each entry is a file named after its function and arguments, or its page's path, holding indented JSON with the RSC rows parsed. Run a local production build and see exactly what gets cached, with its tags and timings.
- **Works locally.** A filesystem backend with the same semantics as S3, conditional writes included.

## Checked daily against the latest Next

The handler relies on a few things outside Next's public API, like the shape of its cache keys and the experimental durable keys behind sticky handlers. [A GitHub Action](.github/workflows/next-latest.yml) installs the latest Next every day and runs the end-to-end tests against a real `next build` and `next start`, so a release that breaks the handler shows up within a day.

## Usage

```sh
npm install next-cache-s3 @aws-sdk/client-s3
```

```js
// cache-handlers/default.mjs
import { createHandler } from 'next-cache-s3'
import { storage } from './storage.mjs'

export default createHandler({ name: 'default', storage })
```

See [the package README](packages/next-cache-s3/README.md) for setup, options and how each part behaves.

## Development

The library is in [`packages/next-cache-s3`](packages/next-cache-s3) and a demo app in [`examples/basic`](examples/basic).

1. `pnpm install`
2. Copy `examples/basic/.env.example` to `examples/basic/.env`
3. `pnpm build && pnpm start`
4. Play around at http://localhost:3000

Next doesn't compile cache handlers, so the library is pre-built on install and before `pnpm build`. Rebuild it with `pnpm build:lib` after changing it.

What's next is in [ROADMAP.md](ROADMAP.md).
