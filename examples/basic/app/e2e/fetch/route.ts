// Used by the e2e tests in `e2e/`, for an entry in the route cache's fetch
// cache.
export async function GET(request: Request) {
  const url = new URL('/e2e/random', request.url)
  const response = await fetch(url, { cache: 'force-cache' })
  return Response.json({ value: await response.text() })
}
