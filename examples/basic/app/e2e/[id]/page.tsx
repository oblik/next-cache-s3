import { cacheLife, cacheTag } from 'next/cache'
import { connection } from 'next/server'
import { randomUUID } from 'node:crypto'

// Used by the e2e tests in `e2e/`. Each test uses its own `id`, so tests don't
// share cache entries or tags.

export const instant = false

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  await connection()
  const { id } = await params
  return <p id="value">{await getValue(id)}</p>
}

async function getValue(id: string) {
  'use cache'
  cacheTag(`e2e-${id}`)
  cacheLife('days')

  return randomUUID()
}
