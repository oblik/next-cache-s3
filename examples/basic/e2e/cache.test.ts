import { expect, inject, it } from 'vitest'

const baseUrl = inject('baseUrl')

async function fetchPage(id: string) {
  const response = await fetch(`${baseUrl}/e2e/${id}`)
  expect(response.status).toBe(200)
  return response.text()
}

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

it('serves a cached render', async () => {
  const first = await getValue('cached')
  expect(await getValue('cached')).toBe(first)
})

it('serves stale content after revalidateTag, then the new render', async () => {
  const first = await getValue('revalidate-tag')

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
