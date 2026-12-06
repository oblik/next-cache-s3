import { connection } from 'next/server'
import { randomUUID } from 'node:crypto'

// What `fetch/route.ts` fetches: a new value on every request.
export async function GET() {
  await connection()
  return new Response(randomUUID())
}
