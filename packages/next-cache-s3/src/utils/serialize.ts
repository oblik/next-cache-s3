import { decode, encode } from './compress.js'
import {
  replaceBuffers,
  replaceBuffersReadable,
  reviveBuffers,
} from './reviveBuffers.js'

export interface SerializeOptions {
  compress: boolean
  base64: boolean
  readableData: boolean
}

/** Turns an entry holding Buffers into a storage object body. */
export async function serialize(
  data: object,
  { compress, base64, readableData }: SerializeOptions
): Promise<Buffer> {
  const replacer = readableData
    ? replaceBuffersReadable
    : base64
      ? replaceBuffers
      : undefined
  const json = JSON.stringify(data, replacer, readableData ? 2 : undefined)
  return compress ? encode(json) : Buffer.from(json, 'utf-8')
}

/** Reverses {@link serialize}. */
export async function deserialize<T>(
  body: Buffer,
  { compress }: Pick<SerializeOptions, 'compress'>
): Promise<T> {
  const json = compress ? await decode(body) : body.toString('utf-8')
  return reviveBuffers(JSON.parse(json)) as T
}
