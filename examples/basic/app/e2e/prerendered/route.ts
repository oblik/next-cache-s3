import { cacheLife } from 'next/cache'
import { randomUUID } from 'node:crypto'

// Used by the e2e setup, which checks that `next build` stored this route's
// entry under the build ID it rendered with.
export async function GET() {
  return Response.json({ value: await getValue() })
}

async function getValue() {
  'use cache'
  cacheLife('days')

  return randomUUID()
}
