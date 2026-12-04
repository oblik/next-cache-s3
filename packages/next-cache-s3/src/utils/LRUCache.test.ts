import { expect, it } from 'vitest'
import { LRUCache } from './LRUCache.js'

it('evicts the least recently used items once over the max size', () => {
  const cache = new LRUCache(10, (v: { size: number }) => v.size)
  cache.set('a', { size: 4 })
  cache.set('b', { size: 4 })
  cache.get('a')
  cache.set('c', { size: 4 })

  expect(['a', 'b', 'c'].filter((k) => cache.has(k))).toEqual(['a', 'c'])
  expect(cache.currentSize).toBe(8)
})
