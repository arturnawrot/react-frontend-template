import { NextResponse } from 'next/server'
import { getPayload } from 'payload'
import config from '@payload-config'
import { PUBLISHED_BLOGS } from '@/utils/blogVisibility'
import { getPublicBlogAuthors } from '@/utils/blogAuthors'
import { PUBLIC_POPULATE } from '@/utils/payload-cache'

export const dynamic = 'force-dynamic'

const MAX_LIMIT = 100

const isObjectId = (value: string) => /^[a-f\d]{24}$/i.test(value)

/** Parse an integer query param; missing or invalid values give `fallback`, others are clamped. */
function clampInt(value: string | null, { fallback, min, max = Number.MAX_SAFE_INTEGER }: { fallback: number; min: number; max?: number }) {
  const n = value === null || value.trim() === '' ? NaN : Number(value)
  return Number.isInteger(n) ? Math.min(Math.max(n, min), max) : fallback
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)

    // Pagination
    const limitParam = searchParams.get('limit')
    const offsetParam = searchParams.get('offset')

    // Filters
    const searchQuery = searchParams.get('search') || ''
    const categories = searchParams.get('categories')?.split(',').filter(Boolean) || []
    const types = searchParams.get('types')?.split(',').filter(Boolean) || []
    // Public input: ignore values that are not a 4-digit year (new Date(NaN) would throw)
    const yearParam = searchParams.get('year')
    const year = yearParam && /^\d{4}$/.test(yearParam) ? yearParam : null
    const authorId = searchParams.get('author')

    // Pagination: fall back to defaults for missing or invalid values, cap the page size
    const limit = clampInt(limitParam, { fallback: 12, min: 1, max: MAX_LIMIT })
    const offset = clampInt(offsetParam, { fallback: 0, min: 0 })

    // Calculate page from offset
    const page = Math.floor(offset / limit) + 1

    const payload = await getPayload({ config })

    // Build where clause (public endpoint: never return drafts)
    const whereConditions: any[] = [PUBLISHED_BLOGS]

    // Text search on title or description
    if (searchQuery) {
      whereConditions.push({
        or: [
          { title: { contains: searchQuery } },
          { description: { contains: searchQuery } },
        ],
      })
    }

    // Filter by categories (relationship field). Invalid IDs match nothing.
    if (categories.length > 0) {
      whereConditions.push({
        categories: {
          in: categories.filter(isObjectId),
        },
      })
    }

    // Filter by types
    if (types.length > 0) {
      whereConditions.push({
        type: {
          in: types,
        },
      })
    }

    // Filter by year (using publishedAt, falling back to createdAt)
    if (year) {
      const yearNum = parseInt(year, 10)
      const startDate = new Date(yearNum, 0, 1).toISOString()
      const endDate = new Date(yearNum + 1, 0, 1).toISOString()
      whereConditions.push({
        or: [
          {
            and: [
              { publishedAt: { greater_than_equal: startDate } },
              { publishedAt: { less_than: endDate } },
            ],
          },
          {
            and: [
              { publishedAt: { exists: false } },
              { createdAt: { greater_than_equal: startDate } },
              { createdAt: { less_than: endDate } },
            ],
          },
        ],
      })
    }

    // Filter by author. An invalid ID must match nothing: Payload would turn it into
    // `null` and return the posts that have no author.
    if (authorId) {
      whereConditions.push({
        author: {
          in: isObjectId(authorId) ? [authorId] : [],
        },
      })
    }

    // Build final where clause
    const where = { and: whereConditions }

    // Fetch blogs with relationships populated
    const result = await payload.find({
      collection: 'blogs',
      where,
      limit,
      page,
      depth: 2, // Populate relationships (author, categories, featuredImage)
      populate: PUBLIC_POPULATE, // public response: no author emails, no linked drafts
      sort: 'publishedAt', // Oldest first
    })

    // Fetch filter options
    const [categoriesResult, authors] = await Promise.all([
      payload.find({
        collection: 'blog-categories',
        limit: 1000,
        sort: 'name',
      }),
      getPublicBlogAuthors(),
    ])

    // Calculate available years from all blogs
    const allBlogsForYears = await payload.find({
      collection: 'blogs',
      where: PUBLISHED_BLOGS,
      limit: 0, // We just need the dates
      select: {
        createdAt: true,
      },
    })

    const yearsSet = new Set<number>()
    // Since we're selecting createdAt, iterate properly
    const allBlogsResult = await payload.find({
      collection: 'blogs',
      where: PUBLISHED_BLOGS,
      limit: 1000,
    })
    allBlogsResult.docs.forEach((blog) => {
      const date = (blog as any).publishedAt || blog.createdAt
      const blogYear = new Date(date).getFullYear()
      yearsSet.add(blogYear)
    })
    const years = Array.from(yearsSet).sort((a, b) => b - a) // Descending

    const allCategories = categoriesResult.docs.map((c) => ({
      id: c.id,
      name: c.name,
      slug: c.slug,
    }))

    return NextResponse.json({
      success: true,
      blogs: result.docs,
      count: result.totalDocs,
      totalPages: result.totalPages,
      currentPage: page,
      hasNextPage: result.hasNextPage,
      hasPrevPage: result.hasPrevPage,
      filters: {
        categories: allCategories,
        authors,
        years,
      },
    })
  } catch (error) {
    console.error('Error searching blogs:', error)

    const errorMessage = error instanceof Error ? error.message : 'An error occurred while searching blogs'

    return NextResponse.json({ error: errorMessage }, { status: 500 })
  }
}
