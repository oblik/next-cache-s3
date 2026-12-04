# Roadmap

`0.1.0` runs in production on a multi-instance Next.js 16 site. The goal is `1.0` once the API has held up there without changes for a while. Each item is done when `pnpm check` passes and it follows the goals and testing policy in [CLAUDE.md](CLAUDE.md).

## Next

- **Release 0.2.0** with memory-only handlers (`persist: false`) and rechecking storage for invalidated LRU entries (`recheck`).
- **CI.** GitHub Actions running `pnpm check` on every push and PR, and `pnpm check:e2e` on `main`.

## Later

- **Sticky handlers.** Keys vary across build machines because the function ID part depends on `.next/cache`. Try `deploymentId`; otherwise key on arguments only.
