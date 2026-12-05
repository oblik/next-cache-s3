import { createHandler } from 'next-cache-s3'
import { storage } from './storage.mjs'

export default createHandler({
  name: 'default',
  storage,
  readableKeys: true,
  readableData: true,
})
