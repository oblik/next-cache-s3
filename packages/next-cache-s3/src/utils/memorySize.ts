/**
 * Roughly the bytes a value keeps in memory: its Buffers, and its strings at
 * two bytes a character. V8 stores a string that way once it has a character
 * outside Latin-1, which rendered HTML nearly always does.
 */
export function memorySizeOf(value: unknown): number {
  if (typeof value === 'string') return value.length * 2
  if (!value || typeof value !== 'object') return 0
  if (ArrayBuffer.isView(value)) return value.byteLength

  let size = 0
  const entries = value instanceof Map ? value : Object.entries(value)
  for (const [key, item] of entries) {
    size += memorySizeOf(key) + memorySizeOf(item)
  }
  return size
}
