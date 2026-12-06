import { createRouteHandler } from 'next-cache-s3'
import { storage } from './storage.mjs'

export default createRouteHandler({
  storage,
  readableKeys: true,
  readableData: true,
})
