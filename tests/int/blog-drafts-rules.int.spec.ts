// @vitest-environment node
/**
 * Blog drafts: the rules that need no database. Visibility helpers, redirect safety,
 * who may run the jobs queue (scheduled publishing), and the Blogs hooks that pick
 * slugs and stamp the publish date, called directly with every edge case.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Where } from 'payload'
import configPromise from '@/payload.config'
import { Blogs } from '@/collections/Blogs'
import { PUBLISHED_BLOGS, blogPath, publishedBlogDocs, publishedBlogsWhere } from '@/utils/blogVisibility'
import { safeRedirectPath } from '@/utils/safeRedirectPath'
import { GET as exitPreview } from '@/app/api/blogs/exit-preview/route'
import { RedirectSignal, redirectTarget } from './helpers/blogTestUtils'

const draftModeState = vi.hoisted(() => ({ enabled: true, disableCalls: 0 }))

vi.mock('next/headers', () => ({
  draftMode: async () => ({
    get isEnabled() {
      return draftModeState.enabled
    },
    enable: () => {
      draftModeState.enabled = true
    },
    disable: () => {
      draftModeState.enabled = false
      draftModeState.disableCalls++
    },
  }),
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}))

vi.mock('next/navigation', async () => {
  const { RedirectSignal } = await import('./helpers/blogTestUtils')
  return {
    redirect: (location: string) => {
      throw new RedirectSignal(location)
    },
    notFound: () => {
      throw new Error('NEXT_NOT_FOUND')
    },
  }
})

describe('blog visibility helpers', () => {
  it('PUBLISHED_BLOGS excludes drafts but keeps posts with no status (created before drafts)', () => {
    expect(PUBLISHED_BLOGS).toEqual({ _status: { not_equals: 'draft' } })
  })

  it('publishedBlogsWhere() is the published rule alone when there is no query', () => {
    expect(publishedBlogsWhere()).toBe(PUBLISHED_BLOGS)
    expect(publishedBlogsWhere(undefined)).toBe(PUBLISHED_BLOGS)
  })

  it('publishedBlogsWhere() ANDs the rule onto a query without changing the query', () => {
    const where: Where = { slug: { equals: 'x' } }
    const copy = structuredClone(where)
    expect(publishedBlogsWhere(where)).toEqual({ and: [PUBLISHED_BLOGS, { slug: { equals: 'x' } }] })
    expect(where).toEqual(copy)
  })

  it('publishedBlogsWhere() cannot be bypassed by an OR in the caller query', () => {
    const where: Where = { or: [{ _status: { equals: 'draft' } }, { slug: { equals: 'x' } }] }
    const result = publishedBlogsWhere(where) as { and: Where[] }
    expect(result.and[0]).toBe(PUBLISHED_BLOGS)
  })

  describe('publishedBlogDocs()', () => {
    it('returns an empty list for null, undefined and empty input', () => {
      expect(publishedBlogDocs(null)).toEqual([])
      expect(publishedBlogDocs(undefined)).toEqual([])
      expect(publishedBlogDocs([])).toEqual([])
    })

    it('drops populated drafts and keeps published and legacy (no status) posts, in order', () => {
      const items = [
        { id: 'a', _status: 'published' },
        { id: 'b', _status: 'draft' },
        { id: 'c' },
        { id: 'd', _status: null },
        { id: 'e', _status: 'draft' },
      ]
      expect(publishedBlogDocs(items).map((i) => i.id)).toEqual(['a', 'c', 'd'])
    })

    it('drops bare IDs (left by deleted posts) and empty entries', () => {
      expect(publishedBlogDocs(['id-1', 42, null, undefined, { id: 'x', _status: 'draft' }, { id: 'y', _status: 'published' }])).toEqual([
        { id: 'y', _status: 'published' },
      ])
    })

    it('does not mutate its input', () => {
      const items = [{ id: 'b', _status: 'draft' }]
      publishedBlogDocs(items)
      expect(items).toHaveLength(1)
    })
  })

  describe('blogPath()', () => {
    it.each([
      ['article', '/article/my-post'],
      ['market-report', '/market-report/my-post'],
      ['investment-spotlight', '/investment-spotlight/my-post'],
    ])('maps type %s to its URL', (type, path) => {
      expect(blogPath({ type, slug: 'my-post' })).toBe(path)
    })

    it('falls back to /article/ for a missing or unknown type', () => {
      expect(blogPath({ slug: 'x' })).toBe('/article/x')
      expect(blogPath({ type: null, slug: 'x' })).toBe('/article/x')
      expect(blogPath({ type: 'podcast', slug: 'x' })).toBe('/article/x')
      expect(blogPath({ type: '__proto__', slug: 'x' })).toBe('/article/x')
    })
  })
})

describe('safeRedirectPath()', () => {
  it.each([
    ['/', '/'],
    ['/article/my-post', '/article/my-post'],
    ['/article/my-post?ref=preview#top', '/article/my-post?ref=preview#top'],
    ['/market-report/q3', '/market-report/q3'],
    ['/a/../article/x', '/article/x'],
  ])('keeps same-site path %j', (input, expected) => {
    expect(safeRedirectPath(input)).toBe(expected)
  })

  it.each([
    ['missing', null],
    ['undefined', undefined],
    ['empty', ''],
    ['protocol-relative', '//evil.example'],
    ['protocol-relative with path', '//evil.example/article/x'],
    ['backslash', '/\\evil.example'],
    ['double backslash', '\\\\evil.example'],
    ['absolute https', 'https://evil.example/'],
    ['absolute http', 'http://evil.example'],
    ['javascript:', 'javascript:alert(1)'],
    ['data:', 'data:text/html,hi'],
    ['tab trick', '/\t/evil.example'],
    ['newline trick', '/\n/evil.example'],
    ['three slashes', '///evil.example'],
  ])('rejects %s', (_label, input) => {
    expect(safeRedirectPath(input as string | null | undefined)).toBe('/')
  })

  it('never returns a path a browser would read as another host', () => {
    for (const input of ['/.//evil.example', '/./\\evil.example', '/%2F/evil.example', '/article/..//evil.example']) {
      const out = safeRedirectPath(input)
      expect(out.startsWith('/')).toBe(true)
      expect(out.startsWith('//')).toBe(false)
      expect(new URL(out, 'https://site.example').host).toBe('site.example')
    }
  })

  it('returns no raw control characters (they would break the Location header)', () => {
    expect(safeRedirectPath('/article/a\tb\nc')).not.toMatch(/[\t\n\r]/)
  })

  it('uses the given fallback', () => {
    expect(safeRedirectPath('//evil.example', '/blog/all')).toBe('/blog/all')
  })
})

describe('GET /api/blogs/exit-preview', () => {
  beforeEach(() => {
    draftModeState.enabled = true
    draftModeState.disableCalls = 0
  })

  const exit = (query: string) => redirectTarget(() => exitPreview(new Request(`http://localhost/api/blogs/exit-preview${query}`)))

  it('turns draft mode off and goes back to the given page', async () => {
    expect(await exit('?path=%2Farticle%2Fmy-post')).toBe('/article/my-post')
    expect(draftModeState.enabled).toBe(false)
    expect(draftModeState.disableCalls).toBe(1)
  })

  it('goes to / without a path', async () => {
    expect(await exit('')).toBe('/')
  })

  it.each(['//evil.example', 'https://evil.example', '/\\evil.example', '/\t/evil.example'])(
    'refuses to redirect off-site (%s) but still turns draft mode off',
    async (path) => {
      expect(await exit(`?path=${encodeURIComponent(path)}`)).toBe('/')
      expect(draftModeState.enabled).toBe(false)
    },
  )

  it('turns a path that normalises to `//host` into a local path, not another site', async () => {
    expect(await exit(`?path=${encodeURIComponent('/.//evil.example')}`)).toBe('/evil.example')
  })

  it('works when draft mode is already off', async () => {
    draftModeState.enabled = false
    expect(await exit('?path=/')).toBe('/')
  })

  it('throws the redirect signal rather than returning a response', async () => {
    await expect(exitPreview(new Request('http://localhost/api/blogs/exit-preview'))).rejects.toBeInstanceOf(RedirectSignal)
  })
})

describe('who may run the jobs queue (GET /api/payload-jobs/run)', () => {
  const originalSecret = process.env.CRON_SECRET
  let run: (args: { req: any }) => boolean | Promise<boolean>

  beforeEach(async () => {
    const config = await configPromise
    run = config.jobs.access!.run as typeof run
    process.env.CRON_SECRET = 'int-test-cron-secret'
  })

  afterEach(() => {
    if (originalSecret === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = originalSecret
  })

  const req = (authorization?: string, user: unknown = null) => ({
    user,
    headers: new Headers(authorization ? { authorization } : {}),
  })

  it('allows a logged-in admin user', async () => {
    expect(await run({ req: req(undefined, { id: 'u1' }) })).toBe(true)
  })

  it('allows the cron container with the right bearer secret', async () => {
    expect(await run({ req: req('Bearer int-test-cron-secret') })).toBe(true)
  })

  it.each([
    ['no header', undefined],
    ['wrong secret', 'Bearer nope'],
    ['secret without scheme', 'int-test-cron-secret'],
    ['other scheme', 'Basic int-test-cron-secret'],
    ['lowercase scheme', 'bearer int-test-cron-secret'],
    ['extra whitespace', 'Bearer  int-test-cron-secret'],
    ['prefix of secret', 'Bearer int-test-cron'],
    ['secret plus suffix', 'Bearer int-test-cron-secret-x'],
  ])('refuses anonymous requests: %s', async (_label, authorization) => {
    expect(await run({ req: req(authorization) })).toBe(false)
  })

  it('refuses everyone anonymous when CRON_SECRET is not configured', async () => {
    delete process.env.CRON_SECRET
    expect(await run({ req: req('Bearer undefined') })).toBe(false)
    expect(await run({ req: req('Bearer ') })).toBe(false)
    expect(await run({ req: req() })).toBe(false)
  })

  it('refuses everyone anonymous when CRON_SECRET is empty', async () => {
    process.env.CRON_SECRET = ''
    expect(await run({ req: req('Bearer ') })).toBe(false)
  })

  it('still allows logged-in users when CRON_SECRET is not configured', async () => {
    delete process.env.CRON_SECRET
    expect(await run({ req: req(undefined, { id: 'u1' }) })).toBe(true)
  })
})

describe('jobs configuration', () => {
  it('runs due jobs in-process outside production only (production uses the cron container)', async () => {
    const config = await configPromise
    // Tests run with NODE_ENV=test: autoRun is on, but crons only start when Payload is
    // initialised with `cron: true` (the Next.js server), never in these tests.
    expect(process.env.NODE_ENV).not.toBe('production')
    expect(config.jobs.autoRun).toEqual([{ cron: '* * * * *', queue: 'default' }])
  })

  it('has GraphQL turned off (its schema cannot be built for this config)', async () => {
    const config = await configPromise
    expect(config.graphQL.disable).toBe(true)
  })
})

describe('Blogs collection config', () => {
  it('has drafts with scheduled publishing', () => {
    expect(Blogs.versions).toMatchObject({ drafts: { schedulePublish: true } })
  })

  it('makes the author optional', () => {
    const author = Blogs.fields.find((f) => 'name' in f && f.name === 'author') as { required?: boolean }
    expect(author.required).not.toBe(true)
  })

  it('never populates related articles (they may point at drafts)', () => {
    const related = Blogs.fields.find((f) => 'name' in f && f.name === 'relatedArticles') as { maxDepth?: number }
    expect(related.maxDepth).toBe(0)
  })

  it('points the admin Preview button at the preview route', () => {
    const preview = Blogs.admin!.preview as (doc: Record<string, unknown>) => string | null
    expect(preview({ id: 'abc123' })).toBe('/api/blogs/preview?id=abc123')
    expect(preview({})).toBeNull()
  })

  describe('read access', () => {
    const read = Blogs.access!.read as (args: { req: { user: unknown } }) => unknown
    it('anonymous visitors get published posts only', () => {
      expect(read({ req: { user: null } })).toEqual(PUBLISHED_BLOGS)
    })
    it('logged-in admin users see everything', () => {
      expect(read({ req: { user: { id: 'u1' } } })).toBe(true)
    })
  })

  it.each(['create', 'update', 'delete'] as const)('only logged-in users may %s', (op) => {
    const access = Blogs.access![op] as (args: { req: { user: unknown } }) => unknown
    expect(access({ req: { user: null } })).toBe(false)
    expect(access({ req: { user: { id: 'u1' } } })).toBe(true)
  })
})

describe('Blogs slug hook (beforeValidate)', () => {
  const hook = Blogs.hooks!.beforeValidate![0] as (args: Record<string, unknown>) => any
  const PLACEHOLDER = /^untitled-draft-[a-z0-9]+$/
  const validate = (data: Record<string, unknown> | undefined, operation: 'create' | 'update', originalDoc?: Record<string, unknown>) =>
    hook({ data, operation, originalDoc, req: {} })

  it('derives the slug from the title on create', () => {
    expect(validate({ title: 'Augusta Q3 Market Report!' }, 'create').slug).toBe('augusta-q3-market-report')
  })

  it('keeps a slug that was typed in', () => {
    expect(validate({ title: 'Some title', slug: 'custom-slug' }, 'create').slug).toBe('custom-slug')
  })

  it('gives an untitled draft a unique placeholder slug', () => {
    const a = validate({}, 'create').slug
    const b = validate({}, 'create').slug
    expect(a).toMatch(PLACEHOLDER)
    expect(b).toMatch(PLACEHOLDER)
    expect(a).not.toBe(b)
  })

  it.each(['???', '   ', '日本語のタイトル', '—'])('uses a placeholder when the title gives no slug (%j)', (title) => {
    expect(validate({ title }, 'create').slug).toMatch(PLACEHOLDER)
  })

  it('replaces the placeholder once the draft gets a title', () => {
    expect(validate({ title: 'Now It Has A Title' }, 'update', { slug: 'untitled-draft-abc', title: null }).slug).toBe('now-it-has-a-title')
  })

  it('replaces a placeholder sent back by the admin form', () => {
    expect(validate({ title: 'Titled', slug: 'untitled-draft-abc' }, 'update', { slug: 'untitled-draft-abc' }).slug).toBe('titled')
  })

  it('keeps the placeholder while the title still gives no slug', () => {
    const data = validate({ title: '???' }, 'update', { slug: 'untitled-draft-abc' })
    expect(data.slug ?? 'untitled-draft-abc').toBe('untitled-draft-abc')
  })

  it('never changes the slug of a post that has a real one when the title is edited', () => {
    const data = validate({ title: 'A Completely New Title' }, 'update', { slug: 'original-url', title: 'Old' })
    expect(data.slug ?? 'original-url').toBe('original-url')
  })

  it('regenerates a slug that was cleared', () => {
    expect(validate({ title: 'Title Here', slug: '' }, 'update', { slug: 'old' }).slug).toBe('title-here')
  })

  it('uses the stored title when the update does not send one', () => {
    expect(validate({ _status: 'published' }, 'update', { slug: 'untitled-draft-x', title: 'Stored Title' }).slug).toBe('stored-title')
  })

  it('does not touch partial updates of posts with a real slug (e.g. the scheduled publish job)', () => {
    expect(validate({ _status: 'published' }, 'update', { slug: 'real', title: 'T' })).toEqual({ _status: 'published' })
  })

  it('returns undefined data unchanged', () => {
    expect(validate(undefined, 'update')).toBeUndefined()
  })
})

describe('Blogs publish date hook (beforeChange)', () => {
  const hook = Blogs.hooks!.beforeChange![0] as (args: Record<string, unknown>) => Promise<any>
  const liveStatus = (status: string | undefined) => {
    const findByID = vi.fn(async () => ({ id: 'p1', _status: status }))
    return { findByID, req: { payload: { findByID } } }
  }
  const change = (args: { data: Record<string, unknown>; operation: 'create' | 'update'; originalDoc?: Record<string, unknown>; live?: string }) => {
    const { findByID, req } = liveStatus(args.live)
    return { findByID, result: hook({ ...args, req }) }
  }
  const isNow = (iso: unknown) => typeof iso === 'string' && Math.abs(Date.parse(iso) - Date.now()) < 5_000

  it('does nothing while drafting', async () => {
    const { result, findByID } = change({ data: { _status: 'draft' }, operation: 'update', originalDoc: { id: 'p1' }, live: 'draft' })
    expect((await result).publishedAt).toBeUndefined()
    expect(findByID).not.toHaveBeenCalled()
  })

  it('does nothing when the status is not part of the save', async () => {
    const { result } = change({ data: { title: 'x' }, operation: 'update', originalDoc: { id: 'p1' }, live: 'draft' })
    expect((await result).publishedAt).toBeUndefined()
  })

  it('stamps now when a post is created as published without a date', async () => {
    const { result, findByID } = change({ data: { _status: 'published' }, operation: 'create' })
    expect(isNow((await result).publishedAt)).toBe(true)
    expect(findByID).not.toHaveBeenCalled()
  })

  it('stamps now on the first publish of a draft', async () => {
    const { result } = change({ data: { _status: 'published' }, operation: 'update', originalDoc: { id: 'p1' }, live: 'draft' })
    expect(isNow((await result).publishedAt)).toBe(true)
  })

  it('keeps a date the editor set (past or future)', async () => {
    for (const date of ['2020-01-15T10:00:00.000Z', '2099-06-01T08:00:00.000Z']) {
      const { result, findByID } = change({ data: { _status: 'published', publishedAt: date }, operation: 'update', originalDoc: { id: 'p1' }, live: 'draft' })
      expect((await result).publishedAt).toBe(date)
      expect(findByID).not.toHaveBeenCalled()
    }
  })

  it('keeps the stored date when the save does not send one', async () => {
    const { result } = change({ data: { _status: 'published' }, operation: 'update', originalDoc: { id: 'p1', publishedAt: '2024-03-01T00:00:00.000Z' }, live: 'draft' })
    expect((await result).publishedAt).toBeUndefined() // not overwritten: Payload keeps the stored value
  })

  it('does not stamp posts that are already live (re-publishing an edit)', async () => {
    const { result } = change({ data: { _status: 'published' }, operation: 'update', originalDoc: { id: 'p1' }, live: 'published' })
    expect((await result).publishedAt).toBeUndefined()
  })

  it('does not stamp posts created before drafts existed (no status yet)', async () => {
    const { result } = change({ data: { _status: 'published' }, operation: 'update', originalDoc: { id: 'p1' }, live: undefined })
    expect((await result).publishedAt).toBeUndefined()
  })

  it('does not stamp when the editor clears the date of a live post', async () => {
    const { result } = change({ data: { _status: 'published', publishedAt: null }, operation: 'update', originalDoc: { id: 'p1', publishedAt: '2024-01-01T00:00:00.000Z' }, live: 'published' })
    expect((await result).publishedAt).toBeNull()
  })

  it('stamps when the editor clears the date of a never-published draft and publishes', async () => {
    const { result } = change({ data: { _status: 'published', publishedAt: null }, operation: 'update', originalDoc: { id: 'p1', publishedAt: '2024-01-01T00:00:00.000Z' }, live: 'draft' })
    expect(isNow((await result).publishedAt)).toBe(true)
  })

  it('reads the live post in the same transaction and without populating', async () => {
    const { result, findByID } = change({ data: { _status: 'published' }, operation: 'update', originalDoc: { id: 'p1' }, live: 'draft' })
    await result
    expect(findByID).toHaveBeenCalledWith(expect.objectContaining({ collection: 'blogs', id: 'p1', depth: 0, req: expect.anything() }))
  })
})
