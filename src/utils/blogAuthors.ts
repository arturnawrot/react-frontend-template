import type { User } from '@/payload-types'
import { cachedFind } from '@/utils/payload-cache'
import { publishedBlogsWhere } from '@/utils/blogVisibility'

/** A blog author as shown publicly. Users are admin accounts: never expose their email. */
export type PublicAuthor = Pick<User, 'id' | 'username'>

/** Authors of published posts, by username: the options of the public author filter. */
export async function getPublicBlogAuthors(): Promise<PublicAuthor[]> {
  const { docs: blogs } = await cachedFind<{ author?: string | null }>('blogs', {
    where: publishedBlogsWhere({ author: { exists: true } }),
    limit: 1000,
    depth: 0,
    select: { author: true },
  })
  const ids = [...new Set(blogs.map((blog) => blog.author).filter((id): id is string => typeof id === 'string'))]
  if (ids.length === 0) return []

  const { docs: users } = await cachedFind<PublicAuthor>('users', {
    where: { id: { in: ids } },
    limit: ids.length,
    depth: 0,
    sort: 'username',
    select: { username: true },
  })
  return users.map(({ id, username }) => ({ id, username }))
}
