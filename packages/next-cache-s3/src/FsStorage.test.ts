// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { FsStorage } from './FsStorage.js'

let root: string
let storage: FsStorage

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cache-handler-fs-'))
  storage = new FsStorage({ dir: root })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('round-trips nested keys, and returns null for missing ones', async () => {
  const key = 'build/x/page/1.json'
  await storage.put(key, Buffer.from('first'))
  await storage.put(key, Buffer.from('second'))

  expect((await storage.get(key))?.body).toEqual(Buffer.from('second'))
  expect(await storage.get('build/x/missing.json')).toBeNull()
})

// The tags manifest relies on these to not lose concurrent updates.
it('writes conditionally on the ETag', async () => {
  const key = 'tags-manifest.json'
  const first = await storage.put(key, Buffer.from('a'), { ifNoneMatch: '*' })
  if (first === 'precondition-failed') throw new Error('unexpected')
  expect(await storage.get(key)).toMatchObject(first)
  expect(await storage.put(key, Buffer.from('b'), { ifNoneMatch: '*' })).toBe(
    'precondition-failed'
  )

  await storage.put(key, Buffer.from('c'), { ifMatch: first.etag })
  expect(
    await storage.put(key, Buffer.from('d'), { ifMatch: first.etag })
  ).toBe('precondition-failed')
  expect((await storage.get(key))?.body).toEqual(Buffer.from('c'))
})
