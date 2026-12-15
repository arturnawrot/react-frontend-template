// @vitest-environment node
/**
 * The author is optional: a blog card must show the author's username when there is
 * one, and nothing (no "Unknown Author", no dangling "·" separator, never an email)
 * when there is none.
 */
import { describe, it, expect } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import BlogCard from '@/components/BlogCard/BlogCard'
import type { Blog } from '@/payload-types'

const blog = (author: unknown): Blog =>
  ({
    id: 'b1',
    type: 'article',
    title: 'Card Title',
    slug: 'card-title',
    description: 'Card description',
    featuredImage: '/placeholder.png',
    categories: [{ id: 'c1', name: 'Market News', slug: 'market-news' }],
    author,
    publishedAt: '2025-03-10T12:00:00.000Z',
    createdAt: '2025-03-01T12:00:00.000Z',
    updatedAt: '2025-03-01T12:00:00.000Z',
  }) as unknown as Blog

const variants = ['default', 'featured', 'story'] as const
const render = (author: unknown, variant: (typeof variants)[number]) =>
  renderToStaticMarkup(React.createElement(BlogCard, { blog: blog(author), variant }))

describe.each(variants)('BlogCard (%s)', (variant) => {
  it('shows the author username', () => {
    const html = render({ id: 'u1', username: 'jane' }, variant)
    expect(html).toContain('jane')
    expect(html).toContain('·')
  })

  it.each([
    ['no author', null],
    ['an undefined author', undefined],
    ['an unpopulated author ID', '6aa8185d97d65f7a65058e35'],
    ['an author without a username', { id: 'u1' }],
  ])('shows no author and no separator for %s', (_label, author) => {
    const html = render(author, variant)
    expect(html).not.toContain('Unknown Author')
    expect(html).not.toContain('·')
    expect(html).toContain('Card Title')
  })

  it('never shows an email, even if one reached the card', () => {
    const html = render({ id: 'u1', email: 'admin@int-test.example' }, variant)
    expect(html).not.toContain('admin@int-test.example')
    expect(html).not.toContain('>admin<')
  })
})
