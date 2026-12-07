import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type {
  HandlerStorage,
  StorageObject,
  StorageOptions,
  StoragePutOptions,
} from './types.js'
import { createLogger, delay, IS_DEBUG } from './utils/debug.js'
import { isErrno } from './utils/isErrno.js'

const TMP_SUFFIX = '.tmp'

export interface FsStorageOptions extends StorageOptions {
  /** Resolved against the current working directory. */
  dir: string
  /**
   * Simulated latency of reads, to mimic S3 in development. Defaults to
   * 150–200 ms when `NEXT_CACHE_S3_DEBUG` is set and none otherwise. Pass
   * `false` to disable.
   */
  readDelay?: FsDelay | false
  /** Like `readDelay`, defaults to 200–300 ms in debug mode. */
  writeDelay?: FsDelay | false
}

export interface FsDelay {
  /** Minimum delay in milliseconds. */
  time: number
  /** Up to this many milliseconds are added randomly. Default: 0. */
  jitter?: number
}

/**
 * Filesystem implementation that should mimic the behaviors of S3 but locally,
 * so that caching can work in development mode.
 */
export class FsStorage implements HandlerStorage {
  protected log = createLogger('FsStorage')

  readonly readable: boolean
  protected root: string
  protected readDelay: FsDelay | false
  protected writeDelay: FsDelay | false

  constructor(options: FsStorageOptions) {
    this.readable = options.readable ?? false
    this.root = resolve(options.dir)
    this.readDelay =
      options.readDelay ?? (IS_DEBUG && { time: 150, jitter: 50 })
    this.writeDelay =
      options.writeDelay ?? (IS_DEBUG && { time: 200, jitter: 100 })
  }

  async get(key: string): Promise<StorageObject | null> {
    const path = join(this.root, key)
    this.log?.(`reading ${path}`)
    if (this.readDelay) {
      await delay(this.readDelay.time, this.readDelay.jitter ?? 0, this.log)
    }
    return readObject(path)
  }

  /**
   * Writes to a temporary file first and then renames it, so a concurrent
   * `get` never observes a partially written entry. Conditions aren't checked
   * atomically with the write like on S3, which is fine for one process.
   */
  async put(
    key: string,
    body: Buffer,
    options?: StoragePutOptions
  ): Promise<{ etag: string } | 'precondition-failed'> {
    const filepath = join(this.root, key)

    if (options?.ifMatch || options?.ifNoneMatch) {
      const current = await readObject(filepath)
      const failed = options.ifNoneMatch
        ? current !== null
        : current?.etag !== options.ifMatch
      if (failed) return 'precondition-failed'
    }

    await mkdir(dirname(filepath), { recursive: true })
    await this.write(filepath, body)
    return { etag: etagOf(body) }
  }

  protected async write(filepath: string, body: Buffer) {
    const tmp = `${filepath}.${randomUUID()}${TMP_SUFFIX}`

    try {
      this.log?.(`writing ${filepath}`)
      if (this.writeDelay) {
        await delay(this.writeDelay.time, this.writeDelay.jitter ?? 0, this.log)
      }
      await writeFile(tmp, body)
      await rename(tmp, filepath)
    } catch (error) {
      await rm(tmp, { force: true })
      throw error
    }
  }
}

async function readObject(path: string): Promise<StorageObject | null> {
  try {
    const body = await readFile(path)
    return { body, etag: etagOf(body) }
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return null
    throw error
  }
}

// Like S3's ETag for objects uploaded in one part, but only ever compared.
function etagOf(body: Buffer) {
  return `"${createHash('md5').update(body).digest('hex')}"`
}
