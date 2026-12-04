---
name: release
description: Prepare and publish a new version of next-cache-s3 to npm.
argument-hint: '[patch | minor | major]'
disable-model-invocation: true
---

Bump: $ARGUMENTS

1. Make sure you're on an up-to-date, clean `main`. If it isn't, stop and say why.
2. Run `pnpm check` and `pnpm check:e2e`. If either fails, stop and report the failure.
3. If no bump was given, propose one from `git log $(git describe --tags --abbrev=0)..HEAD`, following semver.
4. In `packages/next-cache-s3`, run `npm version <bump> --no-git-tag-version`. Update `ROADMAP.md` if it names the release.
5. Run `pnpm pack --dry-run` there, and check that the file list looks right: nothing that shouldn't ship (tests, configs, secrets, stray files).
6. Show me the new version, the commits it includes and the packed files. Then **wait for my go-ahead** before going further.
7. On my go-ahead:
   - Commit as `Release <version>`, tag `v<version>`, then run `pnpm publish --access public` in `packages/next-cache-s3`. If npm asks for a one-time code, ask me for it and pass it with `--otp`.
   - Push with `git push --follow-tags`.
   - Confirm with `npm view next-cache-s3 version`.
