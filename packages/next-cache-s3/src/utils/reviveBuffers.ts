/**
 * `JSON.stringify` replacer that emits Buffers as base64 instead of Node's
 * default number array (`{ type: 'Buffer', data: [12, 34, ...] }`, roughly
 * 3.5 chars per byte). `Buffer#toJSON` runs *before* the replacer, so `value`
 * is already that plain object; the holder (`this[key]`) still has the
 * original Buffer, which is what's checked here.
 *
 * Reversed by {@link reviveBuffers}, which accepts both forms.
 */
export function replaceBuffers(
  this: Record<string, unknown>,
  key: string,
  value: unknown
): unknown {
  const original = this[key]
  if (Buffer.isBuffer(original)) {
    return { type: 'Buffer', data: original.toString('base64') }
  }
  return value
}

/**
 * Like {@link replaceBuffers}, but emits Buffers that are valid UTF-8, like
 * most RSC payloads, as rows, so stored entries can be read by eye.
 */
export function replaceBuffersReadable(
  this: Record<string, unknown>,
  key: string,
  value: unknown
): unknown {
  const original = this[key]
  if (Buffer.isBuffer(original)) {
    const text = original.toString('utf8')
    if (Buffer.from(text, 'utf8').equals(original)) {
      return { type: 'Buffer', encoding: 'rows', data: toRows(text) }
    }
  }
  return replaceBuffers.call(this, key, value)
}

/**
 * Turns `JSON.parse`d Buffer placeholders back into Buffers, in place. Handles
 * both the base64 string form written by {@link replaceBuffers} and Node's
 * default number array form, so entries written with either setting of
 * `base64` stay readable.
 */
export function reviveBuffers<T>(obj: T): T {
  if (!obj || typeof obj !== 'object') return obj

  if (Array.isArray(obj)) {
    // Deliberately cast back to `T` because the mapped array is a different
    // shape than `T`, but is still valid for `T` (Buffers replacing the
    // placeholder objects).
    return obj.map(reviveBuffers) as T
  }

  if ('type' in obj && obj.type === 'Buffer' && 'data' in obj) {
    if ('encoding' in obj && obj.encoding === 'rows') {
      return Buffer.from(fromRows(obj.data as Row[]), 'utf8') as T
    }
    if (typeof obj.data === 'string') {
      const encoding = 'encoding' in obj && obj.encoding === 'utf8'
      return Buffer.from(obj.data, encoding ? 'utf8' : 'base64') as T
    }
    if (Array.isArray(obj.data)) {
      return Buffer.from(obj.data) as T
    }
  }

  const record = obj as Record<string, unknown>
  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue
    record[key] = reviveBuffers(record[key])
  }

  return obj
}

/** An RSC row as `[id, parsed JSON payload]`, or a line kept as is. */
type Row = [string, unknown] | string

/**
 * Splits text into lines and parses the JSON payload of RSC rows
 * (`<id>:<json>`), so they're pretty-printed rather than escaped. A line is
 * parsed only if it serializes back to the same text, which keeps this
 * lossless without having to understand the Flight format: hints, text rows
 * and anything else stay strings.
 */
function toRows(text: string): Row[] {
  return text.split('\n').map((line) => {
    const colon = line.indexOf(':')
    if (colon < 1) return line
    const id = line.slice(0, colon)
    const payload = line.slice(colon + 1)
    try {
      const parsed: unknown = JSON.parse(payload)
      if (JSON.stringify(parsed) === payload) return [id, parsed]
    } catch {
      // Not JSON.
    }
    return line
  })
}

function fromRows(rows: Row[]): string {
  return rows
    .map((row) =>
      typeof row === 'string' ? row : `${row[0]}:${JSON.stringify(row[1])}`
    )
    .join('\n')
}
