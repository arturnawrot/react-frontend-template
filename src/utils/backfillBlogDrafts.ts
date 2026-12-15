import { saveVersion, type Payload } from 'payload'

/**
 * Blogs gained drafts after posts already existed. Each of those posts needs what
 * Payload expects in a drafts-enabled collection, or it disappears from the admin
 * list (the list shows each post's latest version, and these posts have none):
 *   - `_status: 'published'`
 *   - an initial published version
 *
 * Runs on every start (onInit) but only touches posts that still have no `_status`.
 * Setting the status is the per-post claim: it is a single atomic update, so when
 * several server workers start at once only one of them creates a post's version.
 */
export async function backfillBlogDrafts(payload: Payload): Promise<void> {
  const { docs: legacyPosts } = await payload.db.find({
    collection: 'blogs',
    where: { _status: { exists: false } },
    limit: 0,
    pagination: false,
  })

  let migrated = 0
  for (const { id } of legacyPosts) {
    const claimed = await payload.db.updateOne({
      collection: 'blogs',
      where: { and: [{ id: { equals: id } }, { _status: { exists: false } }] },
      // updatedAt: null keeps the post's real "last updated" date (admin list, sitemap lastmod)
      data: { _status: 'published', updatedAt: null },
    })
    if (!claimed) continue // another worker got to it first

    await saveVersion({
      collection: payload.collections.blogs.config,
      docWithLocales: claimed,
      id,
      payload,
      returning: false,
    })
    migrated++
  }

  if (migrated) {
    payload.logger.info(`Blog drafts: marked ${migrated} existing post(s) as published`)
  }
}
