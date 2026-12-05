import { cacheLife, cacheTag } from 'next/cache'
import { randomUUID } from 'node:crypto'

// Used by the e2e tests in `e2e/`, like `[id]`, but fully static, so Next
// stores the whole render in the route cache.

export const instant = false
export const ensureStatic = 'navigation'

export function generateStaticParams() {
  return [{ id: '_' }]
}

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  return <p id="value">{await getValue(id)}</p>
}

async function getValue(id: string) {
  'use cache'
  cacheTag(`e2e-static-${id}`)
  cacheLife('days')

  return randomUUID()
}
