import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  cacheComponents: true,
  cacheHandler: require.resolve('./cache-handlers/route.mjs'),
  cacheHandlers: {
    default: require.resolve('./cache-handlers/default.mjs'),
    sticky: require.resolve('./cache-handlers/sticky.mjs'),
  },
}

export default nextConfig
