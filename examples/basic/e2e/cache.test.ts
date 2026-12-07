// Besides the handler's behavior, these tests and `setup.ts` guard what it
// relies on beyond Next's public API, which any release can break: reading the
// build ID through a `next/dist` import, the shape of Next's cache keys, and
// the experimental durable keys that `sticky` needs.
import { readdir } from 'node:fs/promises'
import { describe, expect, inject, it, vi } from 'vitest'

const baseUrl = inject('baseUrl')
const cacheDir = inject('cacheDir')
const buildDir = inject('buildDir')

async function fetchPage(id: string) {
  const response = await fetch(`${baseUrl}/e2e/${id}`)
  expect(response.status).toBe(200)
  lastCacheHeader = response.headers.get('x-nextjs-cache')
  return response.text()
}

/** Whether Next served the last page from its route cache. */
let lastCacheHeader: string | null = null

async function getValue(id: string) {
  const html = await fetchPage(id)
  const value = html.match(/<p id="value">([^<]+)<\/p>/)?.[1]
  if (!value) throw new Error(`no value in page:\n${html}`)
  return value
}

async function revalidate(params: { tag: string } | { path: string }) {
  const query = new URLSearchParams(params)
  const response = await fetch(`${baseUrl}/e2e/revalidate?${query}`, {
    method: 'POST',
  })
  expect(response.status).toBe(200)
}

/** Submits the `update-tag` form the way a browser without JS would. */
async function updateTag(tag: string) {
  const html = await fetchPage('update-tag')
  const actionField = html.match(/name="(\$ACTION_ID_[^"]+)"/)?.[1]
  if (!actionField) throw new Error(`no server action in page:\n${html}`)

  const body = new FormData()
  body.set(actionField, '')
  body.set('tag', tag)
  const response = await fetch(`${baseUrl}/e2e/update-tag`, {
    method: 'POST',
    body,
    headers: { origin: baseUrl },
    redirect: 'manual',
  })
  expect(response.status).toBeLessThan(400)
}

async function waitForChange(id: string, from: string) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const value = await getValue(id)
    if (value !== from) return value
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`value of ${id} never changed from ${from}`)
}

it('serves a cached render, stale after revalidateTag, then the new one', async () => {
  const first = await getValue('revalidate-tag')
  expect(await getValue('revalidate-tag')).toBe(first)

  await revalidate({ tag: 'e2e-revalidate-tag' })
  expect(await getValue('revalidate-tag')).toBe(first)

  const second = await waitForChange('revalidate-tag', first)
  expect(await getValue('revalidate-tag')).toBe(second)
})

it('renders again right after updateTag', async () => {
  const first = await getValue('updated-tag')

  await updateTag('e2e-updated-tag')
  const second = await getValue('updated-tag')
  expect(second).not.toBe(first)
  expect(await getValue('updated-tag')).toBe(second)
})

it('renders again right after revalidatePath', async () => {
  const first = await getValue('revalidate-path')

  await revalidate({ path: '/e2e/revalidate-path' })
  const second = await getValue('revalidate-path')
  expect(second).not.toBe(first)
  expect(await getValue('revalidate-path')).toBe(second)
})

describe('route cache', () => {
  it('serves a static page, stale after revalidateTag, then the new one', async () => {
    const id = 'static/revalidate-tag'
    const first = await getValue(id)
    expect(await getValue(id)).toBe(first)
    expect(lastCacheHeader).toBe('HIT')

    await revalidate({ tag: 'e2e-static-revalidate-tag' })
    expect(await getValue(id)).toBe(first)

    const second = await waitForChange(id, first)
    expect(await getValue(id)).toBe(second)
    expect(lastCacheHeader).toBe('HIT')
  })

  it('renders a static page again right after revalidatePath', async () => {
    const id = 'static/revalidate-path'
    const first = await getValue(id)

    await revalidate({ path: `/e2e/${id}` })
    const second = await getValue(id)
    expect(second).not.toBe(first)
    expect(await getValue(id)).toBe(second)
  })
})

// The example's local storage is `readable`, so its paths come from parsing
// Next's keys, and this catches a Next release changing their shape for any kind of entry.
it('names entries of every kind readably', async () => {
  await getValue('names')
  await getValue('static/names')
  for (const path of ['prerendered', 'fetch']) {
    expect((await fetch(`${baseUrl}/e2e/${path}`)).status).toBe(200)
  }

  const expected = [
    /^default\/.*app\/e2e\/\[id\]\/page\/\w{6}-names-\w{8}\.json$/,
    /^route-cache\/APP_PAGE\/e2e-static-names-\w{8}\.json$/,
    /^route-cache\/APP_ROUTE\/e2e-prerendered-\w{8}\.json$/,
    /^route-cache\/FETCH\/http-localhost-\d+-e2e-random-\w{8}\.json$/,
  ]
  // `use cache` entries are written in the background.
  await vi.waitFor(async () => {
    const files = await readdir(buildDir, { recursive: true })
    expect(files).toEqual(
      expect.arrayContaining(
        expected.map((name) => expect.stringMatching(name))
      )
    )
  })
})

// `sticky` relies on Next's experimental durable keys, so this catches a Next
// release dropping or changing them.
it('stores sticky entries outside the build', async () => {
  expect((await fetch(baseUrl)).status).toBe(200)
  await vi.waitFor(
    async () => {
      const files = await readdir(`${cacheDir}/sticky`, { recursive: true })
      expect(files).toContainEqual(
        expect.stringMatching(/getStickyData\/.*\.json$/)
      )
    },
    { timeout: 5000 }
  )
})
