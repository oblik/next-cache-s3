import { decode, encode } from './compress.js'
import {
  replaceBuffers,
  replaceBuffersReadable,
  reviveBuffers,
} from './reviveBuffers.js'

export interface SerializeOptions {
  readableData: boolean
}

/**
 * Turns an entry holding Buffers into a storage object body, Brotli-compressed
 * unless it's meant to be readable.
 */
export async function serialize(
  data: object,
  { readableData }: SerializeOptions
): Promise<Buffer> {
  const replacer = readableData ? replaceBuffersReadable : replaceBuffers
  const json = JSON.stringify(data, replacer, readableData ? 2 : undefined)
  return readableData ? Buffer.from(json, 'utf-8') : encode(json)
}

/** Reverses {@link serialize}. */
export async function deserialize<T>(
  body: Buffer,
  { readableData }: SerializeOptions
): Promise<T> {
  const json = readableData ? body.toString('utf-8') : await decode(body)
  return reviveBuffers(JSON.parse(json)) as T
}
