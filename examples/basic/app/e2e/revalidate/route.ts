import { revalidatePath, revalidateTag } from 'next/cache'
import type { NextRequest } from 'next/server'

// Used by the e2e tests in `e2e/`. `updateTag` only works in server actions, so
// it's on the `update-tag` page instead.
export async function POST(request: NextRequest) {
  const tag = request.nextUrl.searchParams.get('tag')
  const path = request.nextUrl.searchParams.get('path')

  if (tag) revalidateTag(tag, 'max')
  if (path) revalidatePath(path)

  return Response.json({ tag, path })
}
