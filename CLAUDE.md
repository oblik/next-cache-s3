# next-cache-s3

A [`cacheHandlers`](https://nextjs.org/docs/app/api-reference/config/next-config-js/cacheHandlers) implementation for Next.js 16 `cacheComponents` / `use cache`, plus a `cacheHandler` for the route cache, backed by S3 (filesystem locally).

This repo is developed entirely by agents, so what you write here will be read and maintained by other agents. Write for a capable reader: they don't need obvious things spelled out, guarded against or tested.

What's left to build, in order, is in [ROADMAP.md](ROADMAP.md). Check it before starting work and update it when the plan changes. It reflects only the current state: remove an item once it's done instead of marking it, since commits show what's done. Items are referenced by their bold name, not by number.

## Goals

Every change should serve these.

- **Freshness first.** Apps cache most things for a long time and rely on revalidating tags for edits. After a revalidation, every instance serves new data as soon as the shared tags manifest propagates (about 0.5–1 s). Stale data is served only when the app asks for it. Several instances regenerating the same entry is cheap, so don't coordinate them at the cost of freshness.
- **Correct across instances.** Sites run several server instances against one bucket, and revalidation reaches every instance through the shared manifest.
- **Fail open.** A storage or parsing error is a cache miss, never a failed request.
- **Cheap hits.** An in-memory LRU sits in front of storage, and memory-only handlers serve cheap loaders while still honoring the shared tags.
- **Focused.** The `use cache` handlers, and the route cache (`cacheHandler`) only as far as `cacheComponents` apps need it: fully static App Router routes and cached `fetch`es, not Pages Router features. No bloat, overengineering or micro-optimizing worthless edge cases.

## Testing

- Test only:
  - a few main paths, as a smoke test that catches anything badly broken;
  - edge cases that aren't obvious from the code _and_ would be disastrous if mishandled.
- Never test small invariants that are obvious from the source, or tiny edge cases.
- Delete tests that don't meet this bar, and merge tests where one can cover several paths.
- Unit tests run against an in-memory `HandlerStorage` with fake timers. E2E tests catch behavior changes in newer Next versions.

## Design

- **One tags manifest** (`tags-manifest.json`), not per-tag objects: one fetch, one in-memory copy, shared by the `use cache` handlers and the route handler. Concurrent writers use conditional writes and replay local updates on a conflict.
- **Explicit configuration.** The consumer writes the handler file and passes storage and options. The package reads no env vars except the debug flag.
- **Sticky handlers are experimental.**

## Layout

pnpm workspace:

- `packages/next-cache-s3` — the library, published to npm as ESM with type declarations
  - `src/index.ts` — the public API; anything not exported there is internal
  - `src/Handler.ts` — the `CacheHandler` implementation: LRU in front of storage, tag checks
  - `src/RouteHandler.ts` — the route cache (`cacheHandler`), checking route and fetch entries' tags against the same manifest, since Next's own check only sees this instance's revalidations
  - `src/TagsManager.ts` — the shared tags manifest, cached with stale-while-revalidate
  - `src/createHandler.ts` — resolves options and the build ID; handlers sharing a storage instance share one `TagsManager`
  - `src/S3Storage.ts`, `src/FsStorage.ts` — `HandlerStorage` backends; the filesystem one mimics S3 semantics
  - Relative imports need a `.js` extension (`module: nodenext`)
- `examples/basic` — demo Next.js app for trying the handler by hand, depending on the library via `workspace:*`
  - `app/e2e/*` — routes only the e2e tests use
  - `cache-handlers/*.mjs` — the handler entry files that `next.config.ts` points to, importing `next-cache-s3`; `route.mjs` is the `cacheHandler`
  - The library resolves to `packages/next-cache-s3/dist`, which is gitignored and built with `pnpm build:lib` (also on install and before `pnpm build`)
  - Next doesn't compile handlers, so rebuild after changing `src` or the app keeps running old code

## Commands

All from the repo root:

- `pnpm check` — typecheck, lint, unit tests, format check. Run it before calling anything done.
- `pnpm test` runs once; `pnpm test:watch` watches
- `pnpm check:e2e` — builds `examples/basic` and runs `examples/basic/e2e` against `next start` on `FsStorage`. Not part of `pnpm check`; run it after changing handler behavior.
- `pnpm build && pnpm start` — builds and runs `examples/basic`; the only way to exercise caching for real, since `next dev` behaves differently
- `NEXT_CACHE_S3_DEBUG=true` (see `examples/basic/.env.example`) turns on handler logs and artificial storage latency
