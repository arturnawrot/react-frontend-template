import type { Payload } from 'payload'
import type { Blog, BlogCategory, Media, User } from '@/payload-types'

/**
 * Database-backed blog tests run against their own throwaway database, never the
 * dev data. Call this from `vi.hoisted()` so it runs before the Payload config
 * (which reads DATABASE_URL) is imported. Every database name ends in `_int_test`,
 * and dropTestDatabase() refuses to drop anything else.
 */
export const TEST_DB_SUFFIX = '_int_test'

export function testDatabaseUrl(baseUrl: string | undefined, name: string): string {
  if (!baseUrl) throw new Error('DATABASE_URL is not set')
  const match = baseUrl.match(/^(mongodb(?:\+srv)?:\/\/[^/?]+)\/?[^?]*(\?.*)?$/)
  if (!match) throw new Error('DATABASE_URL is not a MongoDB connection string')
  return `${match[1]}/${name}${TEST_DB_SUFFIX}${match[2] ?? ''}`
}

export async function dropTestDatabase(payload: Payload): Promise<void> {
  const db = (payload.db as any).connection.db
  if (!db.databaseName.endsWith(TEST_DB_SUFFIX)) {
    throw new Error(`Refusing to drop database "${db.databaseName}": not a test database`)
  }
  await db.dropDatabase()
  await payload.db.destroy?.()
}

/** Wait for the unique indexes (slug, email, ...) that a fresh database does not have yet. */
export async function ensureIndexes(payload: Payload): Promise<void> {
  const models = [
    ...Object.values((payload.db as any).collections),
    ...Object.values((payload.db as any).versions ?? {}),
  ] as { createIndexes: () => Promise<void> }[]
  await Promise.all(models.map((model) => model.createIndexes()))
}

/** A minimal Lexical document with one paragraph. */
export function richText(text: string) {
  return {
    root: {
      type: 'root',
      format: '' as const,
      indent: 0,
      version: 1,
      direction: 'ltr' as const,
      children: [
        {
          type: 'paragraph',
          format: '' as const,
          indent: 0,
          version: 1,
          direction: 'ltr' as const,
          textFormat: 0,
          children: [{ type: 'text', text, detail: 0, format: 0, mode: 'normal', style: '', version: 1 }],
        },
      ],
    },
  }
}

export interface BlogFixtures {
  media: Media
  category: BlogCategory
  otherCategory: BlogCategory
}

export async function createBlogFixtures(payload: Payload): Promise<BlogFixtures> {
  // Written straight to the database: an upload doc without an actual file on disk
  const media = (await payload.db.create({
    collection: 'media',
    data: { alt: 'Test image', filename: 'int-test.png', mimeType: 'image/png', filesize: 1, width: 1, height: 1, url: '/api/media/file/int-test.png' },
  })) as unknown as Media
  const category = await payload.create({ collection: 'blog-categories', data: { name: 'Market News', slug: 'market-news' } })
  const otherCategory = await payload.create({ collection: 'blog-categories', data: { name: 'Leasing', slug: 'leasing' } })
  return { media, category, otherCategory }
}

let userCount = 0
export async function createUser(payload: Payload, name: string): Promise<User & { password: string }> {
  const password = `Int-test-${Math.random().toString(36).slice(2)}!`
  const user = await payload.create({
    collection: 'users',
    data: { email: `${name}-${++userCount}@int-test.example`, username: `${name}-${userCount}`, password },
  })
  return { ...user, password }
}

/** Authorization header of a logged-in admin user, as the admin panel would send it. */
export async function authHeaders(payload: Payload, user: { email: string; password: string }): Promise<Headers> {
  const { token } = await payload.login({ collection: 'users', data: { email: user.email, password: user.password } })
  return new Headers({ Authorization: `JWT ${token}` })
}

type PostInput = Partial<Omit<Blog, 'id' | 'author' | 'categories' | 'featuredImage' | 'relatedArticles' | 'content'>> & {
  author?: string | null
  categories?: string[]
  relatedArticles?: string[]
  content?: string
}

let postCount = 0
/** Create a complete post, published unless `_status: 'draft'` is given. */
export async function createPost(payload: Payload, fx: BlogFixtures, input: PostInput = {}): Promise<Blog> {
  const { content, _status = 'published', ...rest } = input
  const n = ++postCount
  return payload.create({
    collection: 'blogs',
    draft: _status === 'draft',
    data: {
      type: 'article',
      title: `Int test post ${n}`,
      description: `Description of post ${n}`,
      featuredImage: fx.media.id,
      categories: [fx.category.id],
      content: richText(content ?? `Body of post ${n}`) as Blog['content'],
      ...rest,
      _status,
    } as any,
  })
}

/**
 * A post as it was before drafts existed: no `_status`, no versions. Inserted with the
 * MongoDB driver so that no Payload hook or default adds those.
 */
export async function insertLegacyPost(
  payload: Payload,
  fx: BlogFixtures,
  fields: { title: string; slug: string; author?: string; publishedAt?: Date; createdAt?: Date; updatedAt?: Date },
): Promise<string> {
  const model = (payload.db as any).collections.blogs
  const { ObjectId } = (payload.db as any).connection.base.mongo
  const now = new Date()
  const { insertedId } = await model.collection.insertOne({
    type: 'article',
    title: fields.title,
    slug: fields.slug,
    description: `Legacy post ${fields.title}`,
    featuredImage: new ObjectId(fx.media.id),
    categories: [new ObjectId(fx.category.id)],
    ...(fields.author && { author: new ObjectId(fields.author) }),
    content: richText(`Legacy body of ${fields.title}`),
    ...(fields.publishedAt && { publishedAt: fields.publishedAt }),
    createdAt: fields.createdAt ?? now,
    updatedAt: fields.updatedAt ?? fields.createdAt ?? now,
  })
  return String(insertedId)
}

export async function countVersions(payload: Payload, id: string): Promise<{ total: number; latest: number }> {
  const model = (payload.db as any).versions.blogs
  const { ObjectId } = (payload.db as any).connection.base.mongo
  const parent = { $in: [id, new ObjectId(id)] }
  const [total, latest] = await Promise.all([
    model.collection.countDocuments({ parent }),
    model.collection.countDocuments({ parent, latest: true }),
  ])
  return { total, latest }
}

/** What `redirect()` from next/navigation throws in these tests. */
export class RedirectSignal extends Error {
  constructor(public readonly location: string) {
    super(`NEXT_REDIRECT ${location}`)
  }
}

/** Run a route handler that ends in redirect() and return where it redirected to. */
export async function redirectTarget(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
  } catch (error) {
    if (error instanceof RedirectSignal) return error.location
    throw error
  }
  throw new Error('Expected a redirect')
}

/** Every email address of the given users that appears in `value` (serialised as JSON). */
export function leakedEmails(value: unknown, users: { email: string }[]): string[] {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return users.map((u) => u.email).filter((email) => text.includes(email))
}
