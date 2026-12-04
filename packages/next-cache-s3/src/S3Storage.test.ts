import {
  NoSuchKey,
  S3ServiceException,
  type S3Client,
} from '@aws-sdk/client-s3'
import { expect, it, vi } from 'vitest'
import { S3Storage } from './S3Storage.js'

function fakeClient(send: (command: unknown) => Promise<unknown>) {
  return { send: vi.fn(send) } as unknown as S3Client & {
    send: ReturnType<typeof vi.fn>
  }
}

it('returns null for a missing key', async () => {
  const client = fakeClient(async () => {
    throw new NoSuchKey({ message: 'missing', $metadata: {} })
  })
  expect(await new S3Storage({ bucket: 'b', client }).get('x')).toBeNull()
})

function s3Error(name: string, httpStatusCode: number) {
  return new S3ServiceException({
    name,
    $fault: 'client',
    $metadata: { httpStatusCode },
  })
}

// A 409 is another conditional write in flight, which must be retried rather
// than fail the manifest write.
it.each([
  { error: 'PreconditionFailed', status: 412 },
  { error: 'ConditionalRequestConflict', status: 409 },
])(
  'returns precondition-failed for $error ($status)',
  async ({ error, status }) => {
    const client = fakeClient(async () => {
      throw s3Error(error, status)
    })
    const storage = new S3Storage({ bucket: 'b', client })
    expect(await storage.put('x', Buffer.from(''), { ifMatch: '"a"' })).toBe(
      'precondition-failed'
    )
  }
)
