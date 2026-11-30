import { beforeEach, vi } from 'vitest'

// vi.clearAllMocks() in test files clears call history but NOT mockReturnValueOnce
// queues or mockImplementation. This global beforeEach ensures full reset between tests.
beforeEach(() => {
  vi.resetAllMocks()
})

// next/cache needs a Next request/render context that unit tests do not have: revalidateTag throws
// and unstable_cache throws without an incremental cache. Make both inert by default (plain
// functions, so resetAllMocks leaves them alone). Tests that assert on them mock next/cache themselves.
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  revalidateTag: () => undefined,
  unstable_cache: <T extends (...args: never[]) => unknown>(load: T) => load,
}))
