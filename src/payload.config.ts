
import { mongooseAdapter } from '@payloadcms/db-mongodb'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'path'
import { buildConfig } from 'payload'
import { fileURLToPath } from 'url'
import sharp from 'sharp'
import importExportPlugin from 'payload-plugin-import-export'

import { Users } from './collections/Users'
import { Media } from './collections/Media'
import { Pages } from './collections/Pages'
import { PageSEO } from './collections/PageSEO'
import { CSSStyles } from './collections/CSSStyles'
import { CustomHTML } from './collections/CustomHTML'
import { Agents } from './collections/Agents'
import { Roles } from './collections/Roles'
import { Specialties } from './collections/Specialties'
import { ServingLocations } from './collections/ServingLocations'
import { BlogCategories } from './collections/BlogCategories'
import { Blogs } from './collections/Blogs'
import { Jobs } from './collections/Jobs'
import { JobApplications } from './collections/JobApplications'
import { StaticFiles } from './collections/StaticFiles'
import { Navbar } from './globals/Navbar'
import { Footer } from './globals/Footer'
import { SiteSettings } from './globals/SiteSettings'
import { FeaturedPropertiesSets } from './globals/FeaturedPropertiesSets'
import { FeaturedAgentsSets } from './globals/FeaturedAgentsSets'
import { AgentIconsSets } from './globals/AgentIconsSets'
import { FeaturedArticles } from './globals/FeaturedArticles'
import { ProvenTrackRecordSets } from './globals/ProvenTrackRecordSets'
import { TestimonialsSets } from './globals/TestimonialsSets'
import { FAQSets } from './globals/FAQSets'
import { FAQFullPage } from './globals/FAQFullPage'
import { AgentCategories } from './globals/AgentCategories'
import { BlogHighlights } from './globals/BlogHighlights'
import { AvailableJobSets } from './globals/AvailableJobSets'
import { OfficeLocationSets } from './globals/OfficeLocationSets'
import { ConstantLinks } from './globals/ConstantLinks'
import { SiteLock } from './globals/SiteLock'
import { ScriptInjection } from './globals/ScriptInjection'
import { SEOSettings } from './globals/SEOSettings'
import { backfillBlogDrafts } from './utils/backfillBlogDrafts'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

export default buildConfig({
  admin: {
    user: Users.slug,
    importMap: {
      baseDir: path.resolve(dirname),
    },
    components: {
      afterNavLinks: ['/components/ClearBuildoutCache'],
      graphics: {
        Logo: '/components/Logo/LogoDark',
        Icon: '/components/Logo/Icon',
      },
    },
    meta: {
      titleSuffix: 'Real Estate CMS',
      icons: [{ url: '/favicon.ico' }],
    },
  },
  collections: [Users, Media, Pages, PageSEO, CSSStyles, CustomHTML, Agents, Roles, Specialties, ServingLocations, BlogCategories, Blogs, Jobs, JobApplications, StaticFiles],
  globals: [Navbar, Footer, SiteSettings, SiteLock, ScriptInjection, SEOSettings, FeaturedPropertiesSets, FeaturedAgentsSets, AgentIconsSets, FeaturedArticles, ProvenTrackRecordSets, TestimonialsSets, FAQSets, FAQFullPage, AgentCategories, BlogHighlights, AvailableJobSets, OfficeLocationSets, ConstantLinks],
  editor: lexicalEditor(),
  // Not used by the site, and the schema cannot be built: the recursive Container block
  // (src/blocks/Container.ts) produces several GraphQL types named "Container".
  graphQL: {
    disable: true,
  },
  secret: process.env.PAYLOAD_SECRET || '',
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
  db: mongooseAdapter({
    url: process.env.DATABASE_URL || '',
    connectOptions: {
      serverSelectionTimeoutMS: 5000,
    },
  }),
  sharp,
  jobs: {
    access: {
      // Scheduled publishing (blogs) runs through the jobs queue. In production the `cron`
      // container calls GET /api/payload-jobs/run every minute with the CRON_SECRET bearer token.
      run: ({ req }) => {
        if (req.user) return true
        const secret = process.env.CRON_SECRET
        return Boolean(secret) && req.headers.get('authorization') === `Bearer ${secret}`
      },
    },
    // Locally there is no cron container, so run due jobs in-process. Not in production:
    // the clustered server would start one runner per worker.
    ...(process.env.NODE_ENV !== 'production' && {
      autoRun: [{ cron: '* * * * *', queue: 'default' }],
    }),
  },
  onInit: async (payload) => {
    // Non-fatal: public pages already treat posts without a status as published.
    try {
      await backfillBlogDrafts(payload)
    } catch (err) {
      payload.logger.error({ err, msg: 'Could not backfill drafts data for existing blogs' })
    }
  },
  plugins: [
    importExportPlugin({
      enabled: true,
      excludeCollections: ['users'],
    }),
  ],
})
