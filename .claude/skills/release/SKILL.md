---
name: release
description: Prepare and publish a new version of next-cache-s3 to npm.
argument-hint: '[patch | minor | major]'
disable-model-invocation: true
---

Bump: $ARGUMENTS

1. Start from an up-to-date, clean `main`, with `pnpm check` and `pnpm check:e2e` passing. Otherwise stop and say why.
2. If no bump was given, propose one from the commits since the last tag, following semver.
3. Bump the version in `packages/next-cache-s3` without tagging, and update `ROADMAP.md` if it names the release.
4. Dry-run the pack and check that nothing is shipped that shouldn't be.
5. Show me the new version, the included commits and the packed files, then **wait for my go-ahead**.
6. On my go-ahead: commit as `Release <version>`, create an annotated tag `v<version>`, publish with public access, and push the commit and tag. Ask me for the npm one-time code if needed. Confirm the published version.
