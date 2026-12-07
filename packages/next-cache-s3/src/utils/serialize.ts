import { decode, encode } from './compress.js'
import {
  replaceBuffers,
  replaceBuffersReadable,
  reviveBuffers,
} from './reviveBuffers.js'

/**
 * Turns an entry holding Buffers into a storage object body, Brotli-compressed
 * unless it's meant to be readable.
 */
export async function serialize(
  data: object,
  readable: boolean
): Promise<Buffer> {
  const replacer = readable ? replaceBuffersReadable : replaceBuffers
  const json = JSON.stringify(data, replacer, readable ? 2 : undefined)
  return readable ? Buffer.from(json, 'utf-8') : encode(json)
}

/** Reverses {@link serialize}. */
export async function deserialize<T>(
  body: Buffer,
  readable: boolean
): Promise<T> {
  const json = readable ? body.toString('utf-8') : await decode(body)
  return reviveBuffers(JSON.parse(json)) as T
}
