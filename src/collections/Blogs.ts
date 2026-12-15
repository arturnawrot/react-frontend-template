import type { CollectionConfig } from 'payload'
import { lexicalEditor, BlocksFeature } from '@payloadcms/richtext-lexical'
import { slugify } from '../utils/slugify'
import { seoFields } from '../fields/seoFields'
import { createLinkFields } from '../fields/linkField'
import { BlogBannerBlock } from '../blocks/BlogBannerBlock'
import { articleBlocks } from '../blocks/ArticleBlocks'
import { PUBLISHED_BLOGS } from '../utils/blogVisibility'

/** Temporary slug for drafts saved without a title; replaced from the title once one is set. */
const UNTITLED_SLUG_PREFIX = 'untitled-draft-'

function bannerFields(label: string) {
  return [
    {
      name: 'enabled',
      type: 'checkbox' as const,
      label: `Show ${label}`,
      defaultValue: false,
    },
    {
      name: 'image',
      type: 'upload' as const,
      relationTo: 'media' as const,
      admin: {
        condition: (_: unknown, siblingData: Record<string, unknown>) => Boolean(siblingData?.enabled),
        description: 'Banner image',
      },
    },
    ...createLinkFields({ includeText: false }),
  ]
}

export const Blogs: CollectionConfig = {
  slug: 'blogs',
  admin: {
    useAsTitle: 'title',
    defaultColumns: ['title', 'type', '_status', 'author', 'categories', 'publishedAt', 'updatedAt'],
    // "Preview" button: opens the real post page showing the latest (draft) content.
    preview: (doc) => (doc?.id ? `/api/blogs/preview?id=${doc.id}` : null),
  },
  // Drafts: "Save Draft" keeps changes private, "Publish" (or Publish → Schedule) makes them live.
  // Scheduled publishing runs through the Payload jobs queue (see `jobs` in payload.config.ts).
  versions: {
    drafts: {
      schedulePublish: true,
    },
  },
  access: {
    // Public sees published posts only; logged-in admin users see drafts too.
    // NOTE: frontend Local API calls bypass this, so they filter with publishedBlogsWhere().
    read: ({ req: { user } }) => (user ? true : PUBLISHED_BLOGS),
    create: ({ req: { user } }) => Boolean(user), // Authenticated users can create
    update: ({ req: { user } }) => Boolean(user), // Authenticated users can update
    delete: ({ req: { user } }) => Boolean(user), // Authenticated users can delete
  },
  fields: [
    {
      name: 'type',
      type: 'select',
      required: true,
      options: [
        {
          label: 'Article',
          value: 'article',
        },
        {
          label: 'Market Report',
          value: 'market-report',
        },
        {
          label: 'Investment Spotlight',
          value: 'investment-spotlight',
        },
      ],
      defaultValue: 'article',
      admin: {
        description: 'The type of blog post determines its URL structure and related content filtering.',
      },
    },
    {
      name: 'title',
      type: 'text',
      required: true,
    },
    {
      name: 'slug',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      admin: {
        description: 'URL-friendly slug. Auto-generated from title on creation — you can override it manually.',
      },
    },
    {
      name: 'description',
      type: 'textarea',
      admin: {
        description: 'Short description/subtitle for the blog post (shown in hero)',
      },
    },
    {
      name: 'featuredImage',
      type: 'upload',
      relationTo: 'media',
      required: true,
      admin: {
        description: 'Featured image displayed in the hero section',
      },
    },
    {
      name: 'author',
      type: 'relationship',
      relationTo: 'users',
      admin: {
        description: 'Optional. Leave empty to hide the author on the post.',
      },
    },
    {
      name: 'categories',
      type: 'relationship',
      relationTo: 'blog-categories',
      hasMany: true,
      required: true,
      admin: {
        description: 'Blog categories/tags',
      },
    },
    {
      name: 'content',
      type: 'richText',
      required: true,
      editor: lexicalEditor({
        features: ({ defaultFeatures }) => [
          ...defaultFeatures,
          BlocksFeature({ blocks: [BlogBannerBlock, ...articleBlocks] }),
        ],
      }),
      admin: {
        description:
          'Main blog post content. Use the Blocks menu to insert ad banners plus editorial sections — lead answers, key takeaways, table of contents, comparison tables, pull quotes, callouts, CTAs, FAQs and sources.',
      },
    },
    {
      name: 'publishedAt',
      type: 'date',
      admin: {
        date: {
          pickerAppearance: 'dayAndTime',
        },
        description:
          'Date shown publicly on the post. Leave empty to use the date it goes live. Can be set to a past date. This does not schedule the post: use the arrow next to Publish → Schedule Publish, and check that Type is set to "Publish".',
        position: 'sidebar',
      },
    },
    {
      name: 'relatedArticles',
      type: 'relationship',
      relationTo: 'blogs',
      hasMany: true,
      // Always IDs, never populated: these can point at drafts or scheduled posts, and posts are
      // returned whole by public reads (e.g. /api/blogs/search). The post page looks the IDs up
      // itself, published posts only.
      maxDepth: 0,
      admin: {
        description: 'Manually selected related articles. If empty, articles with the same categories and type will be shown.',
      },
    },
    // Investment Spotlight specific fields
    {
      name: 'propertyType',
      type: 'text',
      admin: {
        condition: (data) => data.type === 'investment-spotlight',
        description: 'Property type (e.g., Medical Office)',
      },
    },
    {
      name: 'size',
      type: 'text',
      admin: {
        condition: (data) => data.type === 'investment-spotlight',
        description: 'Property size (e.g., 18,000 SF (3 Buildings))',
      },
    },
    {
      name: 'market',
      type: 'text',
      admin: {
        condition: (data) => data.type === 'investment-spotlight',
        description: 'Market location (e.g., Columbia, SC)',
      },
    },
    {
      name: 'buyerType',
      type: 'text',
      admin: {
        condition: (data) => data.type === 'investment-spotlight',
        description: 'Buyer type (e.g., 1031 Investor (Out of State))',
      },
    },
    {
      name: 'closeTime',
      type: 'text',
      admin: {
        condition: (data) => data.type === 'investment-spotlight',
        description: 'Close time (e.g., 37 days)',
      },
    },
    {
      name: 'status',
      type: 'text',
      admin: {
        condition: (data) => data.type === 'investment-spotlight',
        description: 'Status (e.g., Closed Off-Market)',
      },
    },
    {
      name: 'url',
      type: 'text',
      admin: {
        readOnly: true,
        description: 'Full URL to the blog post (read-only, auto-generated)',
      },
      access: {
        update: () => false, // Prevent updates
      },
      hooks: {
        beforeChange: [
          ({ data, siblingData, req }) => {
            // Compute URL from type and slug
            const type = siblingData?.type || data?.type
            const slug = siblingData?.slug || data?.slug
            
            if (!type || !slug) {
              return ''
            }
            
            // Get domain from request headers or environment variables
            let domain = process.env.NEXT_PUBLIC_SITE_URL
            
            if (!domain && req?.headers) {
              const host = req.headers.get('host') || req.headers.get('x-forwarded-host')
              const protocol = req.headers.get('x-forwarded-proto') || (req.headers.get('host')?.includes('localhost') ? 'http' : 'https')
              if (host) {
                domain = `${protocol}://${host}`
              }
            }
            
            if (!domain && process.env.VERCEL_URL) {
              domain = `https://${process.env.VERCEL_URL}`
            }
            
            // Map type to URL path
            const typePathMap: Record<string, string> = {
              'article': 'article',
              'market-report': 'market-report',
              'investment-spotlight': 'investment-spotlight',
            }
            
            const path = typePathMap[type] || 'article'
            return domain ? `${domain}/${path}/${slug}` : `/${path}/${slug}`
          },
        ],
      },
    },
    {
      name: 'banners',
      type: 'group',
      label: 'Banners',
      admin: {
        description: 'Banner images shown at various positions in the blog post. Each banner links to a URL when clicked.',
      },
      fields: [
        {
          name: 'sidebar',
          type: 'group',
          label: 'Sidebar Banner',
          fields: bannerFields('Sidebar Banner'),
        },
        {
          name: 'beforeContent',
          type: 'group',
          label: 'Before Content Banner',
          fields: bannerFields('Before Content Banner'),
        },
        {
          name: 'afterContent',
          type: 'group',
          label: 'After Content Banner',
          fields: bannerFields('After Content Banner'),
        },
      ],
    },
    seoFields,
  ],
  hooks: {
    beforeValidate: [
      ({ data, originalDoc }) => {
        if (!data) return data
        const slug: unknown = 'slug' in data ? data.slug : originalDoc?.slug
        const hasPlaceholderSlug = typeof slug === 'string' && slug.startsWith(UNTITLED_SLUG_PREFIX)
        if (slug && !hasPlaceholderSlug) return data // a real slug is never changed: it is the post's URL

        // No slug yet (or a placeholder): take it from the title. slugify() keeps only a-z and 0-9,
        // so a title like "???" gives nothing.
        const title: unknown = data.title ?? originalDoc?.title
        const titleSlug = typeof title === 'string' ? slugify(title) : ''
        if (titleSlug) {
          data.slug = titleSlug
        } else if (!slug) {
          // Drafts can be saved without a (usable) title. Slug is unique, so give each one a temporary slug.
          data.slug = `${UNTITLED_SLUG_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
        }
        return data
      },
    ],
    beforeChange: [
      // Posts are drafted (and scheduled) ahead of time, so the creation date is not
      // the publish date. Stamp the real go-live time on first publish if none was set.
      async ({ data, operation, originalDoc, req }) => {
        if (data?._status !== 'published') return data

        const publishedAt = 'publishedAt' in data ? data.publishedAt : originalDoc?.publishedAt
        if (publishedAt) return data

        if (operation === 'update' && originalDoc?.id) {
          // originalDoc is the latest draft; check the live doc to see whether this is a first publish.
          // Posts already live without a date keep falling back to their creation date, as before.
          const live = await req.payload.findByID({
            collection: 'blogs',
            id: originalDoc.id,
            depth: 0,
            select: { _status: true },
            req,
          })
          if (live?._status !== 'draft') return data
        }

        data.publishedAt = new Date().toISOString()
        return data
      },
    ],
    afterRead: [
      ({ doc, req }) => {
        // Compute and add URL to the document
        if (doc.type && doc.slug) {
          // Get domain from request headers or environment variables
          let domain = process.env.NEXT_PUBLIC_SITE_URL
          
          if (!domain && req?.headers) {
            const host = req.headers.get('host') || req.headers.get('x-forwarded-host')
            const protocol = req.headers.get('x-forwarded-proto') || (req.headers.get('host')?.includes('localhost') ? 'http' : 'https')
            if (host) {
              domain = `${protocol}://${host}`
            }
          }
          
          if (!domain && process.env.VERCEL_URL) {
            domain = `https://${process.env.VERCEL_URL}`
          }
          
          // Map type to URL path
          const typePathMap: Record<string, string> = {
            'article': 'article',
            'market-report': 'market-report',
            'investment-spotlight': 'investment-spotlight',
          }
          
          const path = typePathMap[doc.type] || 'article'
          doc.url = domain ? `${domain}/${path}/${doc.slug}` : `/${path}/${doc.slug}`
        }
        return doc
      },
    ],
  },
  timestamps: true,
}

