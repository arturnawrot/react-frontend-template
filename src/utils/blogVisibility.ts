import type { Where } from 'payload'

/**
 * Blogs have drafts enabled. A post that has never been published still lives in
 * the main collection with `_status: 'draft'`, and a plain `payload.find()` does
 * NOT filter it out, so every public read of blogs must apply this rule.
 *
 * `not_equals: 'draft'` (rather than `equals: 'published'`) keeps posts created
 * before drafts were enabled visible even if they have no `_status` yet.
 */
export const PUBLISHED_BLOGS: Where = { _status: { not_equals: 'draft' } }

/** Restrict an optional blogs query to published posts. */
export function publishedBlogsWhere(where?: Where): Where {
  return where ? { and: [PUBLISHED_BLOGS, where] } : PUBLISHED_BLOGS
}

/**
 * The posts of a populated relationship array that may be shown publicly (globals
 * like Featured Articles / Blog Highlights, which editors can point at drafts or
 * scheduled posts). Drops drafts, and the bare IDs left behind by deleted posts.
 */
export function publishedBlogDocs<T extends object>(items: readonly (T | string | number | null | undefined)[] | null | undefined): T[] {
  return (items ?? []).filter(
    (item): item is T => typeof item === 'object' && item !== null && (item as { _status?: unknown })._status !== 'draft',
  )
}

const BLOG_TYPE_PATHS: Record<string, string> = {
  article: 'article',
  'market-report': 'market-report',
  'investment-spotlight': 'investment-spotlight',
}

/** Public path of a post, e.g. `/market-report/q3-augusta`. */
export function blogPath(blog: { type?: string | null; slug?: string | null }): string {
  const type = blog.type && Object.hasOwn(BLOG_TYPE_PATHS, blog.type) ? BLOG_TYPE_PATHS[blog.type] : 'article'
  return `/${type}/${blog.slug ?? ''}`
}
