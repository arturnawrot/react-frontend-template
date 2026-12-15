import { cache } from 'react'
import { draftMode, headers } from 'next/headers'
import { getPayload } from 'payload'
import config from '@payload-config'
import type { Blog, User } from '@/payload-types'
import { cachedFind, PUBLIC_POPULATE } from '@/utils/payload-cache'
import { publishedBlogsWhere } from '@/utils/blogVisibility'

/**
 * The logged-in admin user when this request is a draft preview, otherwise null.
 *
 * Draft mode is only switched on by /api/blogs/preview after an auth check, but
 * the cookie outlives the admin session, so the login is re-checked here too.
 * Wrapped in `cache` so the page and its generateMetadata share one auth lookup.
 */
export const getPreviewUser = cache(async (): Promise<User | null> => {
  const { isEnabled } = await draftMode()
  if (!isEnabled) return null

  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: await headers() })
  return (user as User | null) ?? null
})

/**
 * Find a post by slug. Public requests get the published version (cached);
 * previews get the latest draft straight from the database, never cached.
 */
export async function findBlogBySlug(
  slug: string,
  { depth, previewUser }: { depth: number; previewUser: User | null },
): Promise<Blog | undefined> {
  if (previewUser) {
    const payload = await getPayload({ config })
    const { docs } = await payload.find({
      collection: 'blogs',
      where: { slug: { equals: slug } },
      draft: true,
      depth,
      populate: PUBLIC_POPULATE, // render the same data as the public page
      limit: 1,
      pagination: false,
      user: previewUser,
      overrideAccess: false,
    })
    return docs[0]
  }

  const { docs } = await cachedFind<Blog>('blogs', {
    where: publishedBlogsWhere({ slug: { equals: slug } }),
    depth,
    limit: 1,
  })
  return docs[0]
}
