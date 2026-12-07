import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  export interface ProvidedContext {
    baseUrl: string
    /** Where entries are stored. */
    cacheDir: string
    /** Where this build's entries are stored. */
    buildDir: string
  }
}

const root = fileURLToPath(new URL('..', import.meta.url))

/** Runs `next start` on `FsStorage` with an empty cache, for all tests. */
export default async function setup(project: TestProject) {
  if (!existsSync(`${root}/.next/BUILD_ID`)) {
    throw new Error('examples/basic is not built, run `pnpm build` first')
  }

  // Must match the directory in `cache-handlers/storage.mjs`.
  const cacheDir = `${root}/.next/cache/handler`

  // Prerendering stores entries before `.next/BUILD_ID` exists, so this
  // catches the handler losing track of the build ID Next renders with.
  const buildId = (await readFile(`${root}/.next/BUILD_ID`, 'utf8')).trim()
  if (!existsSync(`${cacheDir}/build/${buildId}/default`)) {
    throw new Error(`\`next build\` stored no entries under build ${buildId}`)
  }

  await rm(cacheDir, { recursive: true, force: true })

  const port = await freePort()
  const baseUrl = `http://localhost:${port}`
  const server = spawn(
    `${root}/node_modules/.bin/next`,
    ['start', '--port', String(port)],
    {
      cwd: root,
      env: {
        ...process.env,
        // Empty instead of unset, so a local `.env` can't switch to S3.
        CACHE_S3_BUCKET: '',
        NEXT_CACHE_S3_DEBUG: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  )

  let output = ''
  server.stdout.on('data', (chunk) => (output += chunk))
  server.stderr.on('data', (chunk) => (output += chunk))

  try {
    await waitForServer(baseUrl, server)
  } catch (error) {
    server.kill()
    throw new Error(`${(error as Error).message}\n${output}`)
  }

  project.provide('baseUrl', baseUrl)
  project.provide('cacheDir', cacheDir)
  project.provide('buildDir', `${cacheDir}/build/${buildId}`)

  return () => {
    server.kill()
  }
}

async function waitForServer(
  baseUrl: string,
  server: ReturnType<typeof spawn>
) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`next start exited with code ${server.exitCode}`)
    }
    try {
      const response = await fetch(`${baseUrl}/e2e/ready`)
      if (response.ok) return
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error('next start did not respond in time')
}

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, () => {
      const address = server.address()
      server.close(() => {
        if (address && typeof address === 'object') resolve(address.port)
        else reject(new Error('no port'))
      })
    })
  })
}
