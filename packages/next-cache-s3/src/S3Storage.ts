import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3'
import type {
  HandlerStorage,
  StorageObject,
  StorageOptions,
  StoragePutOptions,
} from './types.js'
import { createLogger } from './utils/debug.js'

export interface S3StorageOptions extends StorageOptions {
  bucket: string
  /** Ignored when `client` is given. */
  region?: string
  /**
   * Prepended to every object key, so that several apps (or environments) can
   * share one bucket, e.g. `'my-app/'`.
   */
  prefix?: string
  /** A preconfigured client, e.g. for custom credentials or an S3-compatible endpoint. */
  client?: S3Client
  /**
   * Deadline for each get or put, retries and the body included, after which
   * it fails and so becomes a cache miss or a skipped write. The SDK has no
   * timeout by default, and every request waits on the tags manifest read, so
   * one stalled connection could otherwise hang the whole site.
   *
   * S3 answers in tens of milliseconds, and hundreds at worst, so a cache read
   * that takes seconds has already failed, and during an outage every request
   * is slowed by about this much. 2 s still leaves room for a cold start's
   * connection and credential fetch, and for one SDK retry.
   * @default 2000
   */
  timeoutMs?: number
}

/**
 * Stores cache entries as objects in an S3 bucket. Conditional writes need
 * `@aws-sdk/client-s3` 3.700.0 or later, since older versions silently drop
 * `IfMatch` on `PutObject`.
 */
export class S3Storage implements HandlerStorage {
  protected log = createLogger('S3Storage')
  readonly readable: boolean
  protected client: S3Client
  protected bucket: string
  protected prefix: string
  protected timeoutMs: number

  constructor(options: S3StorageOptions) {
    this.readable = options.readable ?? false
    this.bucket = options.bucket
    this.prefix = options.prefix ?? ''
    this.timeoutMs = options.timeoutMs ?? 2000
    this.client = options.client ?? new S3Client({ region: options.region })
  }

  get(key: string): Promise<StorageObject | null> {
    this.log?.(`get: ${key}`)
    return this.withTimeout(`get ${key}`, async (abortSignal) => {
      const data = await this.client
        .send(
          new GetObjectCommand({ Bucket: this.bucket, Key: this.prefix + key }),
          // Also aborts reading the body below.
          { abortSignal }
        )
        .catch((error) => {
          if (!(error instanceof S3ServiceException)) throw error
          if (['NotFound', 'NoSuchKey'].includes(error.name)) return null
          throw error
        })

      if (!data?.Body) return null
      const body = Buffer.from(await data.Body.transformToByteArray())
      return { body, etag: data.ETag ?? '' }
    })
  }

  put(
    key: string,
    body: Buffer,
    options?: StoragePutOptions
  ): Promise<{ etag: string } | 'precondition-failed'> {
    this.log?.(`put: ${key}`)
    return this.withTimeout(`put ${key}`, async (abortSignal) => {
      const data = await this.client
        .send(
          new PutObjectCommand({
            Bucket: this.bucket,
            Key: this.prefix + key,
            Body: body,
            IfMatch: options?.ifMatch,
            IfNoneMatch: options?.ifNoneMatch,
          }),
          { abortSignal }
        )
        .catch((error) => {
          if (!(error instanceof S3ServiceException)) throw error
          // A 409 means another conditional write to the key was in flight,
          // and is retried like a 412.
          // @see https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html
          const status = error.$metadata.httpStatusCode
          if (status === 412 || status === 409)
            return 'precondition-failed' as const
          throw error
        })

      if (data === 'precondition-failed') return data
      return { etag: data.ETag ?? '' }
    })
  }

  /**
   * Only for debuggability: the SDK's abort error just says "aborted", which
   * reads like any network error in the logs. Naming the operation and the
   * timeout makes a slow S3 obvious, and something to alert on.
   */
  protected async withTimeout<T>(
    operation: string,
    run: (abortSignal: AbortSignal) => Promise<T>
  ): Promise<T> {
    const signal = AbortSignal.timeout(this.timeoutMs)
    try {
      return await run(signal)
    } catch (error) {
      if (!signal.aborted) throw error
      throw new Error(`S3 ${operation} timed out after ${this.timeoutMs} ms`, {
        cause: error,
      })
    }
  }
}
