import { describe, it, expect, vi, afterEach } from 'vitest'
import { buildPropertySlugs, propertySlugAliases } from '@/utils/address-slug'
import { buildoutApi, findPropertyBySlug, type BuildoutProperty } from '@/utils/buildout-api'

// Only the fields slugs and ranking read; the rest of BuildoutProperty is irrelevant here
function makeProperty(overrides: Partial<BuildoutProperty> & { id: number }): BuildoutProperty {
  return {
    address: '',
    name: '',
    sale: false,
    sale_listing_published: false,
    lease: false,
    lease_listing_published: false,
    proposal: false,
    sale_deal_status_id: 1,
    lease_deal_status_ids: [],
    created_at: '2025-01-01T00:00:00Z',
    ...overrides,
  } as BuildoutProperty
}

// Mirrors the real Buildout data: 642 York St NE has a lease record and a separate sale record
const yorkLease = makeProperty({
  id: 1651512,
  address: '642 York Street Northeast',
  name: '11,266 SF Industrial Service Facility | 7 Bay Doors | ¾ Acre Fenced Yard',
  lease: true,
  lease_listing_published: true,
  sale_deal_status_id: 0,
  lease_deal_status_ids: [1],
  created_at: '2026-06-01T00:00:00Z',
})
const yorkSale = makeProperty({
  id: 1652711,
  address: '642 York Street Northeast',
  name: ' For Sale- Industrial Service Facility',
  sale: true,
  sale_listing_published: true,
  created_at: '2026-06-10T00:00:00Z',
})
const lancaster = makeProperty({
  id: 100,
  address: '105 Lancaster St SW',
  sale: true,
  sale_listing_published: true,
})

function withSlugs(properties: BuildoutProperty[]): BuildoutProperty[] {
  const slugs = buildPropertySlugs(properties)
  return properties.map((p) => ({ ...p, slug: slugs.get(p.id) }))
}

describe('buildPropertySlugs', () => {
  it('keeps the plain address slug when the address is unique', () => {
    const slugs = buildPropertySlugs([lancaster, yorkLease])
    expect(slugs.get(100)).toBe('105-lancaster-st-sw')
    expect(slugs.get(1651512)).toBe('642-york-street-northeast')
  })

  it('splits separate sale and lease listings at one address by listing type', () => {
    const slugs = buildPropertySlugs([yorkLease, yorkSale, lancaster])
    expect(slugs.get(1651512)).toBe('642-york-street-northeast-for-lease')
    expect(slugs.get(1652711)).toBe('642-york-street-northeast-for-sale')
    expect(slugs.get(100)).toBe('105-lancaster-st-sw')
  })

  it('uses the Buildout id when the listing type does not tell records apart', () => {
    const a = makeProperty({ id: 1598787, address: '116 Courthouse Sq', lease: true })
    const b = makeProperty({ id: 1612668, address: '116 Courthouse Sq', lease: true })
    const slugs = buildPropertySlugs([a, b])
    expect(slugs.get(1598787)).toBe('116-courthouse-sq-1598787')
    expect(slugs.get(1612668)).toBe('116-courthouse-sq-1612668')
  })

  it('gives a sale+lease record the id suffix and a sale-only record "-for-sale"', () => {
    const both = makeProperty({ id: 563291, address: '305 Eighth St', sale: true, lease: true })
    const saleOnly = makeProperty({ id: 894761, address: '305 Eighth St', sale: true })
    const slugs = buildPropertySlugs([both, saleOnly])
    expect(slugs.get(563291)).toBe('305-eighth-st-563291')
    expect(slugs.get(894761)).toBe('305-eighth-st-for-sale')
  })

  it('falls back to the name, then the id, when there is no address', () => {
    const named = makeProperty({ id: 1, name: 'Palmetto Parkway Lot' })
    const blank = makeProperty({ id: 2 })
    const slugs = buildPropertySlugs([named, blank])
    expect(slugs.get(1)).toBe('palmetto-parkway-lot')
    expect(slugs.get(2)).toBe('2')
  })

  it('produces unique slugs', () => {
    const properties = [
      yorkLease,
      yorkSale,
      lancaster,
      makeProperty({ id: 3, address: '642 York Street Northeast', sale: true }),
    ]
    const slugs = [...buildPropertySlugs(properties).values()]
    expect(new Set(slugs).size).toBe(properties.length)
  })
})

describe('propertySlugAliases', () => {
  it('includes the base, id and listing-type slugs', () => {
    expect(propertySlugAliases(yorkSale)).toEqual([
      '642-york-street-northeast',
      '642-york-street-northeast-1652711',
      '642-york-street-northeast-for-sale',
    ])
  })
})

describe('findPropertyBySlug', () => {
  const properties = withSlugs([yorkLease, yorkSale, lancaster])

  it('finds each listing at a shared address by its own slug', () => {
    expect(findPropertyBySlug(properties, '642-york-street-northeast-for-sale')?.id).toBe(1652711)
    expect(findPropertyBySlug(properties, '642-york-street-northeast-for-lease')?.id).toBe(1651512)
  })

  it('finds a property with a unique address by the plain address slug', () => {
    expect(findPropertyBySlug(properties, '105-lancaster-st-sw')?.id).toBe(100)
  })

  it('resolves the plain address of a shared address to the newest active, published listing', () => {
    const match = findPropertyBySlug(properties, '642-york-street-northeast')
    expect(match?.id).toBe(1652711)
    expect(match?.slug).toBe('642-york-street-northeast-for-sale')
  })

  it('prefers an active listing over a newer inactive one at the plain address', () => {
    const closedSale = { ...yorkSale, sale_deal_status_id: 3 }
    const match = findPropertyBySlug(withSlugs([yorkLease, closedSale]), '642-york-street-northeast')
    expect(match?.id).toBe(1651512)
  })

  it('resolves the id-suffixed alias', () => {
    expect(findPropertyBySlug(properties, '642-york-street-northeast-1651512')?.id).toBe(1651512)
  })

  it('still resolves a suffixed URL after the other listing at the address is gone', () => {
    const match = findPropertyBySlug(withSlugs([yorkLease, lancaster]), '642-york-street-northeast-for-lease')
    expect(match?.id).toBe(1651512)
    expect(match?.slug).toBe('642-york-street-northeast')
  })

  it('does not resolve a listing-type alias the property does not have', () => {
    expect(findPropertyBySlug(properties, '105-lancaster-st-sw-for-lease')).toBeUndefined()
  })

  it('returns undefined for an unknown slug', () => {
    expect(findPropertyBySlug(properties, 'nowhere-street')).toBeUndefined()
  })
})

describe('buildoutApi.getAllProperties', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
    vi.unstubAllEnvs()
  })

  it('attaches a unique slug to every property', async () => {
    vi.stubEnv('REDIS_URL', '') // no cache: always fetch
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ message: 'ok', count: 3, properties: [yorkLease, yorkSale, lancaster] }),
    }) as unknown as typeof fetch

    const { properties } = await buildoutApi.getAllProperties({ skipCache: true })

    expect(properties.map((p) => [p.id, p.slug])).toEqual([
      [1651512, '642-york-street-northeast-for-lease'],
      [1652711, '642-york-street-northeast-for-sale'],
      [100, '105-lancaster-st-sw'],
    ])
  })
})
