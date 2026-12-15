// @vitest-environment node
/**
 * Blog drafts from the visitor's side, against a real (throwaway) database: every
 * public way to reach a post (search API, article page data, metadata, sitemap,
 * /blog/all, home page blocks) must hide drafts and pending edits, and never expose
 * the email of an admin user. Also the admin preview flow.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'

await vi.hoisted(async () => {
  const { testDatabaseUrl } = await import('./helpers/blogTestUtils')
  process.env.DATABASE_URL = testDatabaseUrl(process.env.DATABASE_URL, 'blog_public')
})

const nextState = vi.hoisted(() => ({ draftMode: false, enableCalls: 0, headers: new Headers() }))

// Outside Next.js there is no data cache: run cached queries directly
vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}))

vi.mock('next/headers', () => ({
  draftMode: async () => ({
    get isEnabled() {
      return nextState.draftMode
    },
    enable: () => {
      nextState.draftMode = true
      nextState.enableCalls++
    },
    disable: () => {
      nextState.draftMode = false
    },
  }),
  headers: async () => nextState.headers,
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

import { getPayload, type Payload } from 'payload'
import configPromise from '@/payload.config'
import type { Blog, User } from '@/payload-types'
import { GET as searchGET } from '@/app/api/blogs/search/route'
import { GET as previewGET } from '@/app/api/blogs/preview/route'
import { GET as sitemapGET } from '@/app/sitemap.xml/route'
import { findBlogBySlug, getPreviewUser } from '@/utils/blogPreview'
import { getBlogMetadata } from '@/utils/getBlogMetadata'
import { getPublicBlogAuthors } from '@/utils/blogAuthors'
import { cachedFind, getCachedFeaturedArticles, PUBLIC_POPULATE } from '@/utils/payload-cache'
import {
  type BlogFixtures,
  authHeaders,
  createBlogFixtures,
  createPost,
  createUser,
  dropTestDatabase,
  ensureIndexes,
  insertLegacyPost,
  leakedEmails,
  redirectTarget,
} from './helpers/blogTestUtils'

type TestUser = User & { password: string }

let payload: Payload
let fx: BlogFixtures
let authorA: TestUser // has published posts
let authorB: TestUser // only drafts and a pending edit
let userC: TestUser // no posts at all
let allUsers: TestUser[]

const p = {} as Record<'office' | 'report' | 'spotlightDec31' | 'withRelated' | 'liveWithPending', Blog>
let draft: Blog
let draftOldDate: Blog
let untitled: Blog
let reportDraft: Blog
let legacyId: string

const SECRET_TITLE = 'Secret Launch Plan'
const PENDING_TITLE = 'Pending Edit Title'

beforeAll(async () => {
  payload = await getPayload({ config: await configPromise })
  await ensureIndexes(payload)
  fx = await createBlogFixtures(payload)
  authorA = await createUser(payload, 'author-a')
  authorB = await createUser(payload, 'author-b')
  userC = await createUser(payload, 'user-c')
  allUsers = [authorA, authorB, userC]

  p.office = await createPost(payload, fx, {
    title: 'Augusta Office Market',
    author: authorA.id,
    publishedAt: new Date(2024, 5, 15, 12).toISOString(),
  })
  p.report = await createPost(payload, fx, {
    title: 'Q1 Market Report',
    type: 'market-report',
    categories: [fx.otherCategory.id],
    publishedAt: new Date(2025, 2, 10, 12).toISOString(),
  })
  // Year boundaries in local time, like the search API
  p.spotlightDec31 = await createPost(payload, fx, {
    title: 'Year End Spotlight',
    type: 'investment-spotlight',
    author: authorA.id,
    publishedAt: new Date(2024, 11, 31, 23, 59).toISOString(),
  })
  draft = await createPost(payload, fx, { title: SECRET_TITLE, author: authorB.id, _status: 'draft' })
  p.withRelated = await createPost(payload, fx, {
    title: 'New Year Article',
    author: authorA.id,
    publishedAt: new Date(2025, 0, 1, 0, 0).toISOString(),
    relatedArticles: [draft.id, p.report.id],
  })
  p.liveWithPending = await createPost(payload, fx, { title: 'Live Version Title' })
  await payload.update({
    collection: 'blogs',
    id: p.liveWithPending.id,
    draft: true,
    data: { title: PENDING_TITLE, author: authorB.id, _status: 'draft' } as any,
  })
  draftOldDate = await createPost(payload, fx, { title: 'Draft With Old Date', publishedAt: new Date(2019, 5, 1).toISOString(), _status: 'draft' })
  untitled = await payload.create({ collection: 'blogs', draft: true, data: { _status: 'draft' } as any })
  reportDraft = await createPost(payload, fx, { title: 'Draft Market Report', type: 'market-report', _status: 'draft' })
  legacyId = await insertLegacyPost(payload, fx, {
    title: 'Legacy Post',
    slug: 'legacy-post',
    author: authorA.id,
    createdAt: new Date(2023, 4, 5, 12),
  })
}, 180_000)

afterAll(async () => {
  if (payload) await dropTestDatabase(payload)
})

beforeEach(() => {
  nextState.draftMode = false
  nextState.enableCalls = 0
  nextState.headers = new Headers()
})

const publishedIds = () => [p.office.id, p.report.id, p.spotlightDec31.id, p.withRelated.id, p.liveWithPending.id, legacyId]
const unpublishedTitles = [SECRET_TITLE, PENDING_TITLE, 'Draft With Old Date', 'Draft Market Report']

async function search(query = '') {
  const res = await searchGET(new Request(`http://localhost/api/blogs/search${query ? `?${query}` : ''}`))
  const text = await res.text()
  return { status: res.status, text, json: JSON.parse(text) }
}
const ids = (blogs: { id: string }[]) => blogs.map((b) => b.id).sort()

describe('GET /api/blogs/search', () => {
  it('lists published posts (and posts from before drafts), never drafts', async () => {
    const { status, json } = await search('limit=100')
    expect(status).toBe(200)
    expect(ids(json.blogs)).toEqual([...publishedIds()].sort())
    expect(json.count).toBe(publishedIds().length)
  })

  it('never returns or matches unpublished text', async () => {
    const all = await search('limit=100')
    for (const title of unpublishedTitles) expect(all.text).not.toContain(title)
    expect((await search('search=Secret')).json.blogs).toHaveLength(0)
    expect((await search('search=Pending')).json.blogs).toHaveLength(0)
    const live = await search('search=Live%20Version')
    expect(live.json.blogs.map((b: Blog) => b.title)).toEqual(['Live Version Title'])
  })

  it('offers only people with published posts as author filters, by username only', async () => {
    const { json } = await search()
    expect(json.filters.authors).toEqual([{ id: authorA.id, username: authorA.username }])
  })

  it('never contains the email of any user', async () => {
    for (const query of ['', 'limit=100', `author=${authorA.id}`, 'search=Augusta', 'types=market-report']) {
      expect(leakedEmails((await search(query)).text, allUsers)).toEqual([])
    }
  })

  it('gives each post author as id and username only', async () => {
    const { json } = await search('limit=100')
    const authors = json.blogs.map((b: Blog) => b.author).filter((a: unknown) => a && typeof a === 'object')
    expect(authors.length).toBeGreaterThan(0)
    for (const author of authors) {
      expect(Object.keys(author).every((k) => ['id', 'username', 'collection'].includes(k))).toBe(true)
      expect(author.username).toBe(authorA.username)
    }
  })

  it('returns related articles as IDs, so a linked draft is never revealed', async () => {
    const { json, text } = await search('search=New%20Year')
    const [post] = json.blogs
    expect(post.relatedArticles).toEqual([draft.id, p.report.id])
    expect(text).not.toContain(SECRET_TITLE)
  })

  it('returns posts without an author', async () => {
    const { json } = await search('types=market-report')
    expect(ids(json.blogs)).toEqual([p.report.id])
    expect(json.blogs[0].author ?? null).toBeNull()
  })

  describe('filters', () => {
    it.each([
      ['types=market-report', () => [p.report.id]],
      ['types=article,investment-spotlight', () => [p.office.id, p.spotlightDec31.id, p.withRelated.id, p.liveWithPending.id, legacyId]],
      ['categories=OTHER', () => [p.report.id]],
      ['author=A', () => [p.office.id, p.spotlightDec31.id, p.withRelated.id, legacyId]],
      ['author=B', () => []],
      ['author=C', () => []],
      ['search=augusta', () => [p.office.id]],
      ['types=article&author=A', () => [p.office.id, p.withRelated.id, legacyId]],
    ])('%s', async (query, expected) => {
      const q = query
        .replace('OTHER', fx.otherCategory.id)
        .replace('author=A', `author=${authorA.id}`)
        .replace('author=B', `author=${authorB.id}`)
        .replace('author=C', `author=${userC.id}`)
      expect(ids((await search(`${q}&limit=100`)).json.blogs)).toEqual([...expected()].sort())
    })

    it('filters by publish year, with posts published at 23:59 on Dec 31 in the old year', async () => {
      expect(ids((await search('year=2024&limit=100')).json.blogs)).toEqual([p.office.id, p.spotlightDec31.id].sort())
    })

    it('puts posts published at 00:00 on Jan 1 in the new year', async () => {
      expect(ids((await search('year=2025&limit=100')).json.blogs)).toEqual([p.report.id, p.withRelated.id].sort())
    })

    it('uses the creation date for posts without a publish date', async () => {
      expect(ids((await search('year=2023&limit=100')).json.blogs)).toEqual([legacyId])
    })

    it('offers only the years of published posts', async () => {
      const { json } = await search()
      const thisYear = new Date().getFullYear()
      expect(json.filters.years).toEqual([thisYear, 2025, 2024, 2023])
      expect(json.filters.years).not.toContain(2019) // only a draft has that date
    })
  })

  describe('pagination', () => {
    it('pages through the results, oldest first', async () => {
      const first = await search('limit=2&offset=0')
      const second = await search('limit=2&offset=2')
      expect(first.json.hasNextPage).toBe(true)
      // Oldest first; a post without a publish date (from before drafts) sorts first
      expect(first.json.blogs.map((b: Blog) => b.id)).toEqual([legacyId, p.office.id])
      expect(second.json.blogs.map((b: Blog) => b.id)).toEqual([p.spotlightDec31.id, p.withRelated.id])
      const seen = [...first.json.blogs, ...second.json.blogs].map((b: Blog) => b.id)
      expect(new Set(seen).size).toBe(4)
    })

    it('returns an empty page past the end', async () => {
      const { status, json } = await search('offset=500')
      expect(status).toBe(200)
      expect(json.blogs).toEqual([])
    })
  })

  describe('bad input never breaks the endpoint', () => {
    it.each([
      'year=abc',
      'year=99999',
      'year=-1',
      'year=2024.5',
      'year=',
      'limit=abc',
      'limit=0',
      'limit=-5',
      'limit=1.5',
      'limit=999999999',
      'offset=-3',
      'offset=abc',
      'offset=1e9',
      'categories=,,,',
      'types=podcast',
      'search=%25%24%7B%7D%5B%5D(.*)',
      'search=' + 'a'.repeat(5000),
    ])('%s → 200', async (query) => {
      const { status, json } = await search(query)
      expect(status).toBe(200)
      expect(Array.isArray(json.blogs)).toBe(true)
    })

    it('ignores an invalid year instead of filtering everything out', async () => {
      expect((await search('year=abc&limit=100')).json.count).toBe(publishedIds().length)
    })

    it('caps the page size at 100', async () => {
      const { json } = await search('limit=999999')
      expect(json.blogs.length).toBeLessThanOrEqual(100)
    })

    it('treats regex characters in the search text literally', async () => {
      expect((await search('search=.*')).json.blogs).toEqual([])
    })

    it.each(['author=not-an-id', 'categories=not-an-id', `author=${'0'.repeat(24)}`])('%s → no results, no error', async (query) => {
      const { status, json } = await search(query)
      expect(status).toBe(200)
      expect(json.blogs).toEqual([])
    })
  })
})

describe('article page data (findBlogBySlug)', () => {
  it('finds a published post', async () => {
    expect((await findBlogBySlug(p.office.slug, { depth: 3, previewUser: null }))?.id).toBe(p.office.id)
  })

  it('finds a post from before drafts', async () => {
    expect((await findBlogBySlug('legacy-post', { depth: 1, previewUser: null }))?.id).toBe(legacyId)
  })

  it.each([
    ['a draft', () => draft.slug],
    ['an untitled draft (placeholder slug)', () => untitled.slug],
    ['an unknown slug', () => 'does-not-exist'],
    ['an empty slug', () => ''],
  ])('finds nothing for %s', async (_label, slug) => {
    expect(await findBlogBySlug(slug(), { depth: 1, previewUser: null })).toBeUndefined()
  })

  it('shows the published version of a post with a pending edit', async () => {
    expect((await findBlogBySlug(p.liveWithPending.slug, { depth: 1, previewUser: null }))?.title).toBe('Live Version Title')
  })

  it('populates the author without the email', async () => {
    const blog = await findBlogBySlug(p.office.slug, { depth: 3, previewUser: null })
    expect((blog?.author as User).username).toBe(authorA.username)
    expect(leakedEmails(blog, allUsers)).toEqual([])
  })

  it('in preview, shows drafts and pending edits to an admin user', async () => {
    expect((await findBlogBySlug(draft.slug, { depth: 1, previewUser: authorA }))?.title).toBe(SECRET_TITLE)
    expect((await findBlogBySlug(p.liveWithPending.slug, { depth: 1, previewUser: authorA }))?.title).toBe(PENDING_TITLE)
  })

  it('in preview, still finds nothing for an unknown slug', async () => {
    expect(await findBlogBySlug('nope', { depth: 1, previewUser: authorA })).toBeUndefined()
  })

  it('in preview, keeps author emails out too', async () => {
    const blog = await findBlogBySlug(p.liveWithPending.slug, { depth: 3, previewUser: authorA })
    expect(leakedEmails(blog, allUsers)).toEqual([])
  })
})

describe('preview user (getPreviewUser)', () => {
  it('is null when draft mode is off, even for a logged-in user', async () => {
    nextState.headers = await authHeaders(payload, authorA)
    expect(await getPreviewUser()).toBeNull()
  })

  it('is null in draft mode without a login (the cookie outlived the session)', async () => {
    nextState.draftMode = true
    expect(await getPreviewUser()).toBeNull()
  })

  it('is null in draft mode with an invalid token', async () => {
    nextState.draftMode = true
    nextState.headers = new Headers({ Authorization: 'JWT not.a.real.token' })
    expect(await getPreviewUser()).toBeNull()
  })

  it('is the logged-in user in draft mode', async () => {
    nextState.draftMode = true
    nextState.headers = await authHeaders(payload, authorA)
    expect((await getPreviewUser())?.id).toBe(authorA.id)
  })

  it('is null once the user account is deleted (token still unexpired)', async () => {
    nextState.draftMode = true
    const temp = await createUser(payload, 'temp-admin')
    nextState.headers = await authHeaders(payload, temp)
    expect((await getPreviewUser())?.id).toBe(temp.id)
    await payload.delete({ collection: 'users', id: temp.id })
    expect(await getPreviewUser()).toBeNull()
  })
})

describe('page metadata (getBlogMetadata)', () => {
  it('says "Post Not Found" for a draft and does not leak its title', async () => {
    const meta = await getBlogMetadata(`article/${draft.slug}`)
    expect(meta.title).toBe('Post Not Found')
    expect(JSON.stringify(meta)).not.toContain(SECRET_TITLE)
  })

  it('describes a published post without author emails', async () => {
    const meta = await getBlogMetadata(`article/${p.office.slug}`)
    expect(JSON.stringify(meta)).toContain('Augusta Office Market')
    expect(leakedEmails(meta, allUsers)).toEqual([])
  })

  it('uses the published title of a post with a pending edit', async () => {
    const meta = JSON.stringify(await getBlogMetadata(`article/${p.liveWithPending.slug}`))
    expect(meta).toContain('Live Version Title')
    expect(meta).not.toContain(PENDING_TITLE)
  })

  it('describes the draft in preview for a logged-in user', async () => {
    nextState.draftMode = true
    nextState.headers = await authHeaders(payload, authorA)
    expect(JSON.stringify(await getBlogMetadata(`article/${draft.slug}`))).toContain(SECRET_TITLE)
  })

  it('accepts a slug with or without the type prefix', async () => {
    expect(JSON.stringify(await getBlogMetadata(p.office.slug))).toContain('Augusta Office Market')
  })
})

describe('GET /api/blogs/preview (admin "Preview" button)', () => {
  const preview = (query: string, headers?: Headers) =>
    previewGET(new Request(`http://localhost/api/blogs/preview${query}`, { headers }))

  it('requires a login', async () => {
    const res = await preview(`?id=${draft.id}`)
    expect(res.status).toBe(401)
    expect(nextState.enableCalls).toBe(0)
  })

  it('rejects an invalid token', async () => {
    const res = await preview(`?id=${draft.id}`, new Headers({ Authorization: 'JWT forged.token.value' }))
    expect(res.status).toBe(401)
  })

  it('needs a post id', async () => {
    const res = await preview('', await authHeaders(payload, authorA))
    expect(res.status).toBe(400)
    expect(nextState.enableCalls).toBe(0)
  })

  it.each([
    ['an unknown id', '0123456789abcdef01234567'],
    ['a malformed id', 'not-an-id'],
    ['an injection attempt', '{"$ne":null}'],
  ])('answers 404 for %s, without turning on draft mode', async (_label, id) => {
    const res = await preview(`?id=${encodeURIComponent(id)}`, await authHeaders(payload, authorA))
    expect(res.status).toBe(404)
    expect(nextState.enableCalls).toBe(0)
  })

  it('turns on draft mode and opens the draft at its future URL', async () => {
    const headers = await authHeaders(payload, authorA)
    expect(await redirectTarget(() => preview(`?id=${draft.id}`, headers))).toBe(`/article/${draft.slug}`)
    expect(nextState.draftMode).toBe(true)
  })

  it('uses the URL for the post type', async () => {
    const headers = await authHeaders(payload, authorA)
    expect(await redirectTarget(() => preview(`?id=${reportDraft.id}`, headers))).toBe(`/market-report/${reportDraft.slug}`)
  })

  it('previews an untitled draft at its placeholder URL', async () => {
    const headers = await authHeaders(payload, authorA)
    expect(await redirectTarget(() => preview(`?id=${untitled.id}`, headers))).toBe(`/article/${untitled.slug}`)
  })

  it('previews pending edits of a live post', async () => {
    const headers = await authHeaders(payload, authorA)
    expect(await redirectTarget(() => preview(`?id=${p.liveWithPending.id}`, headers))).toBe(`/article/${p.liveWithPending.slug}`)
  })

  it('builds the redirect from the stored post, ignoring anything else in the URL', async () => {
    const headers = await authHeaders(payload, authorA)
    const target = await redirectTarget(() => preview(`?id=${draft.id}&path=//evil.example&slug=evil`, headers))
    expect(target).toBe(`/article/${draft.slug}`)
  })
})

describe('sitemap.xml', () => {
  let xml: string
  // The sitemap also fetches the live Buildout listings. Right after buildout-cache.int.spec.ts
  // has cleared the listings cache that fetch is cold and can take longer than the default 10s.
  beforeAll(async () => {
    const res = await sitemapGET()
    expect(res.status).toBe(200)
    xml = await res.text()
  }, 60_000)

  it('lists published posts under their type URL', () => {
    expect(xml).toContain(`/article/${p.office.slug}<`)
    expect(xml).toContain(`/market-report/${p.report.slug}<`)
    expect(xml).toContain(`/investment-spotlight/${p.spotlightDec31.slug}<`)
    expect(xml).toContain('/article/legacy-post<')
    expect(xml).toContain(`/article/${p.liveWithPending.slug}<`)
  })

  it('leaves out drafts and placeholder slugs', () => {
    expect(xml).not.toContain(draft.slug)
    expect(xml).not.toContain(reportDraft.slug)
    expect(xml).not.toContain('untitled-draft-')
  })
})

describe('/blog/all page', () => {
  let props: Record<string, any>
  beforeAll(async () => {
    const { default: AllContentPage } = await import('@/app/(frontend)/blog/all/page')
    const tree = (await AllContentPage()) as any
    const children: any[] = [tree.props.children].flat(3)
    props = children.find((child) => child?.props?.initialBlogs)!.props
  })

  it('shows published posts only', () => {
    expect(props.initialBlogs.every((b: Blog) => publishedIds().includes(b.id))).toBe(true)
    expect(props.initialTotalCount).toBe(publishedIds().length)
  })

  it('offers authors by username only, and only those with published posts', () => {
    expect(props.authors).toEqual([{ id: authorA.id, username: authorA.username }])
  })

  it('offers the years of published posts, by publish date', () => {
    expect(props.years).toEqual([new Date().getFullYear(), 2025, 2024, 2023])
  })

  it('sends no unpublished text and no emails to the browser', () => {
    const json = JSON.stringify(props)
    for (const title of unpublishedTitles) expect(json).not.toContain(title)
    expect(leakedEmails(json, allUsers)).toEqual([])
  })
})

describe('home page blocks', () => {
  let renderBlock: (typeof import('@/utils/renderBlocks'))['renderBlock']
  beforeAll(async () => {
    ;({ renderBlock } = await import('@/utils/renderBlocks'))
    // Editors can pick drafts and scheduled posts in these globals
    await payload.updateGlobal({
      slug: 'blogHighlights',
      data: {
        featuredPosts: { enabled: true, posts: [draft.id, p.office.id, p.liveWithPending.id] },
        flexibleSections: [{ title: 'Picked', selectionMode: 'manual', manualArticles: [draft.id, p.report.id] }],
      } as any,
    })
    await payload.updateGlobal({
      slug: 'featuredArticles',
      data: { sets: [{ name: 'Home', articles: [draft.id, p.office.id, reportDraft.id] }] } as any,
    })
  })

  describe('Blog Highlights', () => {
    let props: Record<string, any>
    beforeAll(async () => {
      const el = (await renderBlock({ blockType: 'blogHighlightsBlock' } as any, 0)) as any
      props = el.props.children.props
    })

    it('drops drafts from the featured posts and keeps the published version of pending edits', () => {
      const posts = props.config.featuredPosts.posts
      expect(posts.map((b: Blog) => b.id)).toEqual([p.office.id, p.liveWithPending.id])
      expect(posts[1].title).toBe('Live Version Title')
    })

    it('drops drafts from manually picked articles', () => {
      expect(props.config.flexibleSections[0].manualArticles.map((b: Blog) => b.id)).toEqual([p.report.id])
    })

    it('lists only published posts as the latest posts', () => {
      expect(props.initialBlogs.every((b: Blog) => publishedIds().includes(b.id))).toBe(true)
    })

    it('sends cards only: no post bodies, but the publish date', () => {
      for (const post of [...props.initialBlogs, ...props.config.featuredPosts.posts, ...props.config.flexibleSections[0].manualArticles]) {
        expect(post.content).toBeUndefined()
        expect(post.relatedArticles).toBeUndefined()
        expect('publishedAt' in post).toBe(true)
      }
    })

    it('offers authors by username only', () => {
      expect(props.authors).toEqual([{ id: authorA.id, username: authorA.username }])
    })

    it('sends no unpublished text and no emails to the browser', () => {
      const json = JSON.stringify(props)
      for (const title of unpublishedTitles) expect(json).not.toContain(title)
      expect(leakedEmails(json, allUsers)).toEqual([])
    })
  })

  describe('Insights (Featured Articles set)', () => {
    it('drops drafts from the set', async () => {
      const el = (await renderBlock({ blockType: 'insightsSection', featuredArticleSetName: 'Home' } as any, 0)) as any
      expect(el.props.articles.map((a: { title: string }) => a.title)).toEqual(['Augusta Office Market'])
    })

    it('renders nothing for an unknown set name', async () => {
      const el = (await renderBlock({ blockType: 'insightsSection', featuredArticleSetName: 'Nope' } as any, 0)) as any
      expect(el.props.articles).toEqual([])
    })
  })

  it('skips a deleted post in Blog Highlights instead of showing an empty card', async () => {
    const doomed = await createPost(payload, fx, { title: 'Soon Deleted Highlight' })
    await payload.updateGlobal({
      slug: 'blogHighlights',
      data: {
        featuredPosts: { enabled: true, posts: [doomed.id, p.office.id] },
        flexibleSections: [{ title: 'Picked', selectionMode: 'manual', manualArticles: [doomed.id, p.report.id] }],
      } as any,
    })
    await payload.delete({ collection: 'blogs', id: doomed.id })
    const el = (await renderBlock({ blockType: 'blogHighlightsBlock' } as any, 0)) as any
    const { config } = el.props.children.props
    expect(config.featuredPosts.posts.map((b: Blog) => b.id)).toEqual([p.office.id])
    expect(config.flexibleSections[0].manualArticles.map((b: Blog) => b.id)).toEqual([p.report.id])
  })

  it('skips a deleted post in a Featured Articles set instead of showing an empty card', async () => {
    const doomed = await createPost(payload, fx, { title: 'Soon Deleted' })
    await payload.updateGlobal({ slug: 'featuredArticles', data: { sets: [{ name: 'Gone', articles: [doomed.id, p.office.id] }] } as any })
    await payload.delete({ collection: 'blogs', id: doomed.id })
    const el = (await renderBlock({ blockType: 'insightsSection', featuredArticleSetName: 'Gone' } as any, 0)) as any
    expect(el.props.articles.map((a: { title: string }) => a.title)).toEqual(['Augusta Office Market'])
  })
})

describe('public data helpers', () => {
  it('cachedFind populates authors without emails', async () => {
    const { docs } = await cachedFind<Blog>('blogs', { where: { id: { equals: p.office.id } }, depth: 2 })
    expect((docs[0].author as User).username).toBe(authorA.username)
    expect(leakedEmails(docs, allUsers)).toEqual([])
  })

  it('cached globals populate linked posts as cards plus status', async () => {
    await payload.updateGlobal({ slug: 'featuredArticles', data: { sets: [{ name: 'Check', articles: [p.office.id, draft.id] }] } as any })
    const global = (await getCachedFeaturedArticles()) as any
    const articles = global.sets.find((s: any) => s.name === 'Check').articles
    const allowed = new Set(['id', ...Object.keys(PUBLIC_POPULATE.blogs), 'url'])
    for (const article of articles) {
      expect(Object.keys(article).filter((k) => !allowed.has(k))).toEqual([])
    }
    expect(articles.map((a: Blog) => a._status)).toEqual(['published', 'draft'])
    expect(leakedEmails(global, allUsers)).toEqual([])
  })

  describe('getPublicBlogAuthors()', () => {
    it('lists authors of published posts only, sorted by username', async () => {
      const zed = await createUser(payload, 'zed')
      const amy = await createUser(payload, 'amy')
      const a = await createPost(payload, fx, { author: zed.id })
      const b = await createPost(payload, fx, { author: amy.id })
      const names = (await getPublicBlogAuthors()).map((x) => x.username)
      expect(names).toEqual([...names].sort())
      expect(names).toEqual(expect.arrayContaining([amy.username, zed.username, authorA.username]))
      expect(names).not.toContain(authorB.username)
      expect(names).not.toContain(userC.username)
      await payload.delete({ collection: 'blogs', where: { id: { in: [a.id, b.id] } } })
    })

    it('skips authors whose account was deleted, and their posts still work', async () => {
      const gone = await createUser(payload, 'gone')
      const post = await createPost(payload, fx, { title: 'Orphaned Author Post', author: gone.id })
      await payload.delete({ collection: 'users', id: gone.id })
      expect((await getPublicBlogAuthors()).map((x) => x.id)).not.toContain(gone.id)
      const { status, json } = await search('search=Orphaned')
      expect(status).toBe(200)
      expect(json.blogs.map((b: Blog) => b.id)).toEqual([post.id])
      expect(typeof json.blogs[0].author === 'object' && json.blogs[0].author !== null).toBe(false)
      await payload.delete({ collection: 'blogs', id: post.id })
    })
  })
})
