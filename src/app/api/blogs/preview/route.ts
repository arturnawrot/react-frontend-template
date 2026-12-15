import { draftMode } from 'next/headers'
import { redirect } from 'next/navigation'
import { getPayload } from 'payload'
import config from '@payload-config'
import { blogPath } from '@/utils/blogVisibility'

export const dynamic = 'force-dynamic'

/**
 * Target of the admin "Preview" button on a blog post (see `admin.preview` in
 * collections/Blogs.ts). Only logged-in admin users can turn on draft mode; the
 * redirect path is built from the stored post, never from the query string.
 */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: request.headers })

  if (!user) {
    return new Response('Log in to the admin panel to preview drafts.', { status: 401 })
  }

  const id = new URL(request.url).searchParams.get('id')
  if (!id) {
    return new Response('Missing post id.', { status: 400 })
  }

  let path: string
  try {
    const blog = await payload.findByID({
      collection: 'blogs',
      id,
      draft: true,
      depth: 0,
      select: { type: true, slug: true },
      user,
      overrideAccess: false,
    })
    if (!blog.slug) {
      return new Response('Give the post a slug (or title) and save it before previewing.', { status: 400 })
    }
    path = blogPath(blog)
  } catch {
    return new Response('Post not found.', { status: 404 })
  }

  ;(await draftMode()).enable()
  redirect(path)
}
