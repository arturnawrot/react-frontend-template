// @vitest-environment node
/**
 * Blog drafts against a real (throwaway) MongoDB database: saving drafts, publishing,
 * the publish date, who can see what, scheduled publishing through the jobs queue,
 * and the backfill that adopts posts created before drafts existed.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

await vi.hoisted(async () => {
  const { testDatabaseUrl } = await import('./helpers/blogTestUtils')
  process.env.DATABASE_URL = testDatabaseUrl(process.env.DATABASE_URL, 'blog_lifecycle')
})

import { getPayload, type Payload } from 'payload'
import configPromise from '@/payload.config'
import type { Blog, User } from '@/payload-types'
import { backfillBlogDrafts } from '@/utils/backfillBlogDrafts'
import {
  type BlogFixtures,
  countVersions,
  createBlogFixtures,
  createPost,
  createUser,
  dropTestDatabase,
  ensureIndexes,
  insertLegacyPost,
} from './helpers/blogTestUtils'

let payload: Payload
let fx: BlogFixtures
let editor: User & { password: string }

const PLACEHOLDER = /^untitled-draft-[a-z0-9]+$/
const anon = { overrideAccess: false } as const
const msSince = (iso: string | null | undefined) => Date.now() - Date.parse(iso ?? '')
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The stored main document, bypassing access control and drafts. */
const stored = (id: string) => payload.findByID({ collection: 'blogs', id, depth: 0 })
/** What an anonymous visitor gets for this post (null when hidden). */
const publicView = (id: string) =>
  payload.findByID({ collection: 'blogs', id, depth: 0, ...anon }).catch((e) => {
    if (e?.status === 404) return null
    throw e
  })

beforeAll(async () => {
  payload = await getPayload({ config: await configPromise })
  await ensureIndexes(payload)
  fx = await createBlogFixtures(payload)
  editor = await createUser(payload, 'editor')
}, 120_000)

afterAll(async () => {
  if (payload) await dropTestDatabase(payload)
})

describe('saving drafts', () => {
  it('saves a draft that has only a title (publishing would need more)', async () => {
    const draft = await payload.create({ collection: 'blogs', draft: true, data: { title: 'Only A Title', _status: 'draft' } as any })
    expect(draft._status).toBe('draft')
    expect(draft.slug).toBe('only-a-title')
    expect(draft.featuredImage ?? null).toBeNull()
  })

  it('saves several untitled drafts side by side (each gets its own placeholder slug)', async () => {
    const a = await payload.create({ collection: 'blogs', draft: true, data: { _status: 'draft' } as any })
    const b = await payload.create({ collection: 'blogs', draft: true, data: { _status: 'draft' } as any })
    expect(a.slug).toMatch(PLACEHOLDER)
    expect(b.slug).toMatch(PLACEHOLDER)
    expect(a.slug).not.toBe(b.slug)
  })

  it('saves drafts whose titles give no slug (symbols, non-Latin text)', async () => {
    const a = await payload.create({ collection: 'blogs', draft: true, data: { title: '???', _status: 'draft' } as any })
    const b = await payload.create({ collection: 'blogs', draft: true, data: { title: '市場レポート', _status: 'draft' } as any })
    expect(a.slug).toMatch(PLACEHOLDER)
    expect(b.slug).toMatch(PLACEHOLDER)
  })

  it('gives an untitled draft its real slug once it gets a title, and publishes under it', async () => {
    const draft = await createPost(payload, fx, { title: undefined as any, _status: 'draft' })
    expect(draft.slug).toMatch(PLACEHOLDER)
    const named = await payload.update({ collection: 'blogs', id: draft.id, draft: true, data: { title: 'Named Later', _status: 'draft' } as any })
    expect(named.slug).toBe('named-later')
    // Draft saves only write a version: the stored post changes on the first publish
    expect((await stored(draft.id)).slug).toBe(draft.slug)
    await payload.update({ collection: 'blogs', id: draft.id, data: { _status: 'published' } as any })
    const live = await payload.find({ collection: 'blogs', where: { slug: { equals: 'named-later' } }, ...anon })
    expect(live.docs.map((d) => d.id)).toEqual([draft.id])
  })

  it('refuses to publish an incomplete post, which stays a hidden draft', async () => {
    const draft = await payload.create({ collection: 'blogs', draft: true, data: { title: 'Incomplete Post', _status: 'draft' } as any })
    await expect(payload.update({ collection: 'blogs', id: draft.id, data: { _status: 'published' } as any })).rejects.toMatchObject({
      name: 'ValidationError',
    })
    expect((await stored(draft.id))._status).toBe('draft')
    expect(await publicView(draft.id)).toBeNull()
  })

  it('publishes a complete post that has no author', async () => {
    const post = await createPost(payload, fx, { title: 'No Author Post' })
    expect(post._status).toBe('published')
    expect(post.author ?? null).toBeNull()
    expect((await publicView(post.id))?.title).toBe('No Author Post')
  })

  it('lets the author be removed from a published post', async () => {
    const post = await createPost(payload, fx, { author: editor.id })
    const updated = await payload.update({ collection: 'blogs', id: post.id, data: { author: null } })
    expect(updated.author ?? null).toBeNull()
  })

  it('refuses a second post whose title gives the same slug (the URL must be unique)', async () => {
    await createPost(payload, fx, { title: 'Same Title' })
    await expect(createPost(payload, fx, { title: 'Same  Title!' })).rejects.toMatchObject({ name: 'ValidationError' })
    await expect(
      payload.create({ collection: 'blogs', draft: true, data: { title: 'Same Title', _status: 'draft' } as any }),
    ).rejects.toMatchObject({ name: 'ValidationError' })
  })

  it('keeps the URL of a published post when its title is edited', async () => {
    const post = await createPost(payload, fx, { title: 'Original Headline' })
    const updated = await payload.update({ collection: 'blogs', id: post.id, data: { title: 'Better Headline' } })
    expect(updated.slug).toBe('original-headline')
  })

  it('deletes a post together with its versions', async () => {
    const post = await createPost(payload, fx)
    await payload.update({ collection: 'blogs', id: post.id, draft: true, data: { title: 'Pending change', _status: 'draft' } as any })
    expect((await countVersions(payload, post.id)).total).toBeGreaterThan(0)
    await payload.delete({ collection: 'blogs', id: post.id })
    expect((await countVersions(payload, post.id)).total).toBe(0)
  })
})

describe('publish date (publishedAt)', () => {
  it('is set to now when a post is created as published', async () => {
    const post = await createPost(payload, fx)
    expect(msSince(post.publishedAt)).toBeLessThan(10_000)
  })

  it('stays empty while a post is drafted, however often it is saved', async () => {
    const draft = await createPost(payload, fx, { _status: 'draft' })
    await payload.update({ collection: 'blogs', id: draft.id, draft: true, data: { title: 'Draft edit', _status: 'draft' } as any })
    expect((await stored(draft.id)).publishedAt ?? null).toBeNull()
  })

  it('is set to the time of the first publish, not the time the draft was created', async () => {
    const draft = await createPost(payload, fx, { _status: 'draft' })
    await sleep(1_100)
    const before = Date.now()
    const published = await payload.update({ collection: 'blogs', id: draft.id, data: { _status: 'published' } as any })
    expect(Date.parse(published.publishedAt!)).toBeGreaterThanOrEqual(before - 5)
    expect(Date.parse(published.publishedAt!)).toBeGreaterThan(Date.parse(draft.createdAt))
  })

  it('keeps a past date chosen by the editor', async () => {
    const post = await createPost(payload, fx, { publishedAt: '2021-05-04T12:00:00.000Z' })
    expect(post.publishedAt).toBe('2021-05-04T12:00:00.000Z')
  })

  it('keeps a future date, and the post is live anyway (the date does not schedule it)', async () => {
    const post = await createPost(payload, fx, { publishedAt: '2099-01-01T09:00:00.000Z' })
    expect(post.publishedAt).toBe('2099-01-01T09:00:00.000Z')
    expect(await publicView(post.id)).not.toBeNull()
  })

  it('does not change when a live post is edited and re-published', async () => {
    const post = await createPost(payload, fx)
    await sleep(20)
    const edited = await payload.update({ collection: 'blogs', id: post.id, data: { title: 'Edited later', _status: 'published' } as any })
    expect(edited.publishedAt).toBe(post.publishedAt)
  })

  it('does not change when a newer draft of a live post is published', async () => {
    const post = await createPost(payload, fx)
    await payload.update({ collection: 'blogs', id: post.id, draft: true, data: { title: 'Draft of live post', _status: 'draft' } as any })
    const republished = await payload.update({ collection: 'blogs', id: post.id, data: { _status: 'published' } as any })
    expect(republished.title).toBe('Draft of live post')
    expect(republished.publishedAt).toBe(post.publishedAt)
  })

  it('survives unpublishing and publishing again', async () => {
    const post = await createPost(payload, fx)
    await payload.update({ collection: 'blogs', id: post.id, data: { _status: 'draft' } as any })
    const again = await payload.update({ collection: 'blogs', id: post.id, data: { _status: 'published' } as any })
    expect(again.publishedAt).toBe(post.publishedAt)
  })

  it('stays empty for posts that were live before drafts existed (the site shows their creation date)', async () => {
    const id = await insertLegacyPost(payload, fx, { title: 'Legacy No Date', slug: 'legacy-no-date' })
    await backfillBlogDrafts(payload)
    const republished = await payload.update({ collection: 'blogs', id, data: { title: 'Legacy No Date (edited)', _status: 'published' } as any })
    expect(republished.publishedAt ?? null).toBeNull()
  })
})

describe('who sees what', () => {
  let published: Blog
  let draft: Blog
  let liveWithPendingDraft: Blog
  let legacyId: string

  beforeAll(async () => {
    published = await createPost(payload, fx, { title: 'Visible Post' })
    draft = await createPost(payload, fx, { title: 'Secret Draft', _status: 'draft' })
    liveWithPendingDraft = await createPost(payload, fx, { title: 'Live Title', content: 'Live body' })
    await payload.update({
      collection: 'blogs',
      id: liveWithPendingDraft.id,
      draft: true,
      data: { title: 'Pending Title', _status: 'draft' } as any,
    })
    legacyId = await insertLegacyPost(payload, fx, { title: 'Legacy Visible', slug: 'legacy-visible' })
  })

  const ids = () => [published.id, draft.id, liveWithPendingDraft.id, legacyId]

  it('anonymous visitors list published and legacy posts, never drafts', async () => {
    const { docs } = await payload.find({ collection: 'blogs', where: { id: { in: ids() } }, depth: 0, ...anon })
    expect(docs.map((d) => d.title).sort()).toEqual(['Legacy Visible', 'Live Title', 'Visible Post'])
  })

  it('anonymous visitors get 404 for a draft by ID', async () => {
    await expect(payload.findByID({ collection: 'blogs', id: draft.id, ...anon })).rejects.toMatchObject({ status: 404 })
  })

  it('anonymous visitors see the published version of a post that has a pending draft', async () => {
    const doc = await payload.findByID({ collection: 'blogs', id: liveWithPendingDraft.id, depth: 0, ...anon })
    expect(doc.title).toBe('Live Title')
    expect(doc._status).toBe('published')
  })

  it('asking for drafts (draft: true) does not reveal unpublished content to anonymous visitors', async () => {
    const { docs } = await payload.find({ collection: 'blogs', draft: true, where: { id: { in: ids() } }, depth: 0, ...anon })
    const titles = docs.map((d) => d.title)
    expect(titles).not.toContain('Secret Draft')
    expect(titles).not.toContain('Pending Title')
    const single = await payload
      .findByID({ collection: 'blogs', id: liveWithPendingDraft.id, draft: true, depth: 0, ...anon })
      .catch(() => null)
    expect(single?.title).not.toBe('Pending Title')
  })

  it('anonymous visitors cannot read version history', async () => {
    await expect(payload.findVersions({ collection: 'blogs', where: { parent: { equals: draft.id } }, ...anon })).rejects.toMatchObject({
      status: 403,
    })
  })

  it('anonymous visitors cannot create, edit or delete posts', async () => {
    await expect(payload.create({ collection: 'blogs', draft: true, data: { title: 'x', _status: 'draft' } as any, ...anon })).rejects.toMatchObject({ status: 403 })
    await expect(payload.update({ collection: 'blogs', id: published.id, data: { title: 'hacked' }, ...anon })).rejects.toMatchObject({ status: 403 })
    await expect(payload.delete({ collection: 'blogs', id: published.id, ...anon })).rejects.toMatchObject({ status: 403 })
    expect((await stored(published.id)).title).toBe('Visible Post')
  })

  it('logged-in admin users see drafts and pending changes', async () => {
    const { docs } = await payload.find({ collection: 'blogs', draft: true, where: { id: { in: ids() } }, depth: 0, user: editor, overrideAccess: false })
    const titles = docs.map((d) => d.title)
    expect(titles).toContain('Secret Draft')
    expect(titles).toContain('Pending Title')
  })

  it('the stored post keeps the published content and status while a draft is pending', async () => {
    const doc = await stored(liveWithPendingDraft.id)
    expect(doc.title).toBe('Live Title')
    expect(doc._status).toBe('published')
  })

  it('the Local API without overrideAccess: false DOES return drafts (why public pages filter with PUBLISHED_BLOGS)', async () => {
    const { docs } = await payload.find({ collection: 'blogs', where: { id: { equals: draft.id } }, depth: 0 })
    expect(docs).toHaveLength(1)
  })

  it('unpublishing takes a post offline', async () => {
    const post = await createPost(payload, fx)
    await payload.update({ collection: 'blogs', id: post.id, data: { _status: 'draft' } as any })
    expect(await publicView(post.id)).toBeNull()
    expect((await stored(post.id))._status).toBe('draft')
  })
})

describe('scheduled publishing (jobs queue)', () => {
  type ScheduleType = 'publish' | 'unpublish'
  const schedule = (id: string, type: ScheduleType, waitUntil: Date, by?: { id: string }) =>
    payload.jobs.queue({
      task: 'schedulePublish',
      waitUntil,
      input: {
        type,
        doc: { relationTo: 'blogs', value: id },
        ...(by && { user: { relationTo: 'users', value: by.id } }),
      } as any,
    })
  const due = () => new Date(Date.now() - 1_000)
  const runDueJobs = () => payload.jobs.run({ queue: 'default', limit: 100 })
  const jobsFor = async (id: string) =>
    (await payload.find({ collection: 'payload-jobs', limit: 100, depth: 0 })).docs.filter((j: any) => j.input?.doc?.value === id)

  it('does nothing before the scheduled time', async () => {
    const draft = await createPost(payload, fx, { _status: 'draft' })
    await schedule(draft.id, 'publish', new Date(Date.now() + 60 * 60_000))
    await runDueJobs()
    expect((await stored(draft.id))._status).toBe('draft')
    const [job] = await jobsFor(draft.id)
    expect(job?.completedAt ?? null).toBeNull()
    await payload.delete({ collection: 'payload-jobs', id: job!.id })
  })

  it('publishes the latest draft when due, stamps the date, and removes the finished job', async () => {
    const draft = await createPost(payload, fx, { title: 'Scheduled v1', _status: 'draft' })
    await payload.update({ collection: 'blogs', id: draft.id, draft: true, data: { title: 'Scheduled v2', _status: 'draft' } as any })
    await schedule(draft.id, 'publish', due(), editor)
    await runDueJobs()
    const live = await publicView(draft.id)
    expect(live?.title).toBe('Scheduled v2')
    expect(msSince(live?.publishedAt)).toBeLessThan(10_000)
    expect(await jobsFor(draft.id)).toHaveLength(0)
  })

  it('publishes without a scheduling user (job queued by the system)', async () => {
    const draft = await createPost(payload, fx, { _status: 'draft' })
    await schedule(draft.id, 'publish', due())
    await runDueJobs()
    expect((await stored(draft.id))._status).toBe('published')
  })

  it('keeps an editor-chosen date when publishing on schedule', async () => {
    const draft = await createPost(payload, fx, { _status: 'draft', publishedAt: '2020-02-02T10:00:00.000Z' })
    await schedule(draft.id, 'publish', due(), editor)
    await runDueJobs()
    expect((await stored(draft.id)).publishedAt).toBe('2020-02-02T10:00:00.000Z')
  })

  it('takes a live post offline on an unpublish schedule and keeps its date', async () => {
    const post = await createPost(payload, fx)
    await schedule(post.id, 'unpublish', due(), editor)
    await runDueJobs()
    expect(await publicView(post.id)).toBeNull()
    expect((await stored(post.id)).publishedAt).toBe(post.publishedAt)
  })

  it('leaves a live post as it is when it is "published" again on schedule', async () => {
    const post = await createPost(payload, fx)
    await schedule(post.id, 'publish', due(), editor)
    await runDueJobs()
    const doc = await stored(post.id)
    expect(doc._status).toBe('published')
    expect(doc.publishedAt).toBe(post.publishedAt)
  })

  it('refuses to publish an incomplete draft on schedule: the job fails and the post stays hidden', async () => {
    const draft = await payload.create({ collection: 'blogs', draft: true, data: { title: 'Scheduled But Incomplete', _status: 'draft' } as any })
    await schedule(draft.id, 'publish', due(), editor)
    await runDueJobs()
    expect(await publicView(draft.id)).toBeNull()
    const [job] = await jobsFor(draft.id)
    expect(job?.hasError).toBe(true)
  })

  it('fails if the scheduling user was deleted before the publish time (the post must be re-scheduled)', async () => {
    const leaver = await createUser(payload, 'leaver')
    const draft = await createPost(payload, fx, { _status: 'draft' })
    await schedule(draft.id, 'publish', due(), leaver)
    await payload.delete({ collection: 'users', id: leaver.id })
    await runDueJobs()
    expect((await stored(draft.id))._status).toBe('draft')
    const [job] = await jobsFor(draft.id)
    expect(job?.hasError).toBe(true)
  })

  it('deleting a post cancels its schedule, and other due jobs still run', async () => {
    const doomed = await createPost(payload, fx, { _status: 'draft' })
    const other = await createPost(payload, fx, { _status: 'draft' })
    await schedule(doomed.id, 'publish', new Date(Date.now() + 60 * 60_000), editor)
    await schedule(other.id, 'publish', due(), editor)
    expect(await jobsFor(doomed.id)).toHaveLength(1)
    await payload.delete({ collection: 'blogs', id: doomed.id })
    expect(await jobsFor(doomed.id)).toHaveLength(0)
    await runDueJobs()
    expect((await stored(other.id))._status).toBe('published')
  })

  it('a failing job does not stop the other due jobs', async () => {
    const broken = await payload.create({ collection: 'blogs', draft: true, data: { title: 'Broken Scheduled Draft', _status: 'draft' } as any })
    const fine = await createPost(payload, fx, { _status: 'draft' })
    await schedule(broken.id, 'publish', due(), editor)
    await schedule(fine.id, 'publish', due(), editor)
    await runDueJobs()
    expect((await stored(fine.id))._status).toBe('published')
    expect((await stored(broken.id))._status).toBe('draft')
  })

  it('runs each job once even when two runners pick up the queue at the same time', async () => {
    const draft = await createPost(payload, fx, { _status: 'draft' })
    await schedule(draft.id, 'publish', due(), editor)
    await Promise.all([runDueJobs(), runDueJobs()])
    expect((await stored(draft.id))._status).toBe('published')
    const versions = await payload.findVersions({ collection: 'blogs', where: { parent: { equals: draft.id } }, limit: 100 })
    expect(versions.docs.filter((v) => v.version._status === 'published')).toHaveLength(1)
  })
})

describe('backfill of posts created before drafts existed', () => {
  const LEGACY_UPDATED = new Date('2025-01-02T03:04:05.000Z')
  let legacyA: string
  let legacyB: string
  let draft: Blog

  beforeAll(async () => {
    legacyA = await insertLegacyPost(payload, fx, {
      title: 'Legacy A',
      slug: 'legacy-a',
      author: editor.id,
      publishedAt: new Date('2024-07-01T00:00:00.000Z'),
      createdAt: new Date('2024-06-30T00:00:00.000Z'),
      updatedAt: LEGACY_UPDATED,
    })
    legacyB = await insertLegacyPost(payload, fx, { title: 'Legacy B', slug: 'legacy-b', updatedAt: LEGACY_UPDATED })
    draft = await createPost(payload, fx, { _status: 'draft' })
  })

  const adminListIds = async () =>
    (await payload.find({ collection: 'blogs', draft: true, limit: 1000, depth: 0, user: editor, overrideAccess: false })).docs.map((d) => d.id)

  it('without it, legacy posts are missing from the admin list (it lists latest versions)', async () => {
    const listed = await adminListIds()
    expect(listed).not.toContain(legacyA)
    expect(listed).not.toContain(legacyB)
  })

  it('marks legacy posts published with exactly one version, keeping their data and "last updated" date', async () => {
    const info = vi.spyOn(payload.logger, 'info')
    await backfillBlogDrafts(payload)
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/marked \d+ existing post\(s\) as published/))
    info.mockRestore()

    for (const id of [legacyA, legacyB]) {
      const doc = await stored(id)
      expect(doc._status).toBe('published')
      expect(doc.updatedAt).toBe(LEGACY_UPDATED.toISOString())
      expect(await countVersions(payload, id)).toEqual({ total: 1, latest: 1 })
    }
    const a = await stored(legacyA)
    expect(a.title).toBe('Legacy A')
    expect(a.slug).toBe('legacy-a')
    expect(a.publishedAt).toBe('2024-07-01T00:00:00.000Z')
    expect(typeof a.author === 'object' ? a.author?.id : a.author).toBe(editor.id)
  })

  it('then lists them in the admin and keeps them public', async () => {
    const listed = await adminListIds()
    expect(listed).toEqual(expect.arrayContaining([legacyA, legacyB]))
    expect((await publicView(legacyA))?.title).toBe('Legacy A')
  })

  it('leaves posts that already have a status alone', async () => {
    const before = await countVersions(payload, draft.id)
    await backfillBlogDrafts(payload)
    expect((await stored(draft.id))._status).toBe('draft')
    expect(await countVersions(payload, draft.id)).toEqual(before)
  })

  it('does nothing (and logs nothing) on later starts', async () => {
    const info = vi.spyOn(payload.logger, 'info')
    await backfillBlogDrafts(payload)
    expect(info).not.toHaveBeenCalled()
    info.mockRestore()
    expect(await countVersions(payload, legacyA)).toEqual({ total: 1, latest: 1 })
  })

  it('creates one version per post when several server workers start at once', async () => {
    const ids = await Promise.all(
      ['C', 'D', 'E'].map((x) => insertLegacyPost(payload, fx, { title: `Legacy ${x}`, slug: `legacy-${x.toLowerCase()}` })),
    )
    await Promise.all([backfillBlogDrafts(payload), backfillBlogDrafts(payload), backfillBlogDrafts(payload), backfillBlogDrafts(payload)])
    for (const id of ids) {
      expect(await countVersions(payload, id)).toEqual({ total: 1, latest: 1 })
      expect((await stored(id))._status).toBe('published')
    }
  })

  it('does not stop at a legacy post whose required fields are missing', async () => {
    const model = (payload.db as any).collections.blogs
    const { insertedId } = await model.collection.insertOne({ title: 'Broken Legacy', slug: 'broken-legacy', createdAt: new Date(), updatedAt: new Date() })
    const ok = await insertLegacyPost(payload, fx, { title: 'Legacy F', slug: 'legacy-f' })
    await backfillBlogDrafts(payload)
    expect((await stored(String(insertedId)))._status).toBe('published')
    expect((await stored(ok))._status).toBe('published')
  })
})
