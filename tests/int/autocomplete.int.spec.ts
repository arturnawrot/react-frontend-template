import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/geocoding/autocomplete/route'
import type { BuildoutProperty } from '@/utils/buildout-api'
import type { AddressSuggestion } from '@/components/LocationSearchSuggestion/LocationSearchSuggestion'

// Only the fields the autocomplete route and search filter read
function makeProperty(overrides: Partial<BuildoutProperty> & { id: number }): BuildoutProperty {
  return {
    address: '',
    name: '',
    city: 'Aiken',
    state: 'SC',
    zip: '29801',
    sale: false,
    sale_listing_published: false,
    lease: false,
    lease_listing_published: false,
    proposal: false,
    sale_deal_status_id: 1,
    lease_deal_status_ids: [1],
    created_at: '2025-01-01T00:00:00Z',
    ...overrides,
  } as BuildoutProperty
}

const forSale = { sale: true, sale_listing_published: true }
const forLease = { lease: true, lease_listing_published: true }

const properties = [
  // Separate lease and sale listings of one building (the 642 York St NE case)
  makeProperty({ id: 1651512, address: '642 York Street Northeast', name: '11,266 SF Industrial Service Facility', ...forLease }),
  makeProperty({ id: 1652711, address: '642 York Street Northeast', name: ' For Sale- Industrial Service Facility', ...forSale }),
  // Two lease listings at one address: only the name tells them apart
  makeProperty({ id: 1598787, address: '116 Courthouse Sq', name: '116 Courthouse Sq - Downtown Edgefield ', ...forLease }),
  makeProperty({ id: 1612668, address: '116 Courthouse Sq', name: '116 Courthouse Square - Upstairs', ...forLease }),
  makeProperty({ id: 100, address: '105 York Rd', name: 'Corner Retail', ...forSale }),
]

async function suggest(query: string, extra: Record<string, string> = {}): Promise<AddressSuggestion[]> {
  const params = new URLSearchParams({ query, ...extra })
  const response = await GET(new NextRequest(`http://localhost/api/geocoding/autocomplete?${params}`))
  const data = await response.json()
  expect(data.success).toBe(true)
  return data.suggestions
}

describe('GET /api/geocoding/autocomplete', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.stubEnv('REDIS_URL', '') // no cache: always read the mocked Buildout list
    global.fetch = vi.fn().mockImplementation(async () => ({
      ok: true,
      json: async () => ({ message: 'ok', count: properties.length, properties: structuredClone(properties) }),
    })) as unknown as typeof fetch
  })

  afterEach(() => {
    global.fetch = originalFetch
    vi.unstubAllEnvs()
  })

  it('suggests each listing at a shared address separately, labeled and linked to its own page', async () => {
    const york = (await suggest('642 York')).filter((s) => s.mainText === '642 York Street Northeast')

    expect(york).toEqual([
      expect.objectContaining({
        id: 'buildout-1651512',
        propertySlug: '642-york-street-northeast-for-lease',
        listingType: 'For Lease',
        listingName: '11,266 SF Industrial Service Facility',
        fullAddress: '642 York Street Northeast, Aiken, SC, 29801',
      }),
      expect.objectContaining({
        id: 'buildout-1652711',
        propertySlug: '642-york-street-northeast-for-sale',
        listingType: 'For Sale',
        listingName: 'For Sale- Industrial Service Facility',
        fullAddress: '642 York Street Northeast, Aiken, SC, 29801',
      }),
    ])
  })

  it('tells same-type listings at one address apart by name', async () => {
    const suggestions = await suggest('116 Courthouse')

    expect(suggestions.map((s) => [s.propertySlug, s.listingType, s.listingName])).toEqual([
      ['116-courthouse-sq-1598787', 'For Lease', '116 Courthouse Sq - Downtown Edgefield'],
      ['116-courthouse-sq-1612668', 'For Lease', '116 Courthouse Square - Upstairs'],
    ])
  })

  it('leaves single-listing addresses unlabeled', async () => {
    const [retail] = (await suggest('105 York')).filter((s) => s.id === 'buildout-100')

    expect(retail.propertySlug).toBe('105-york-rd')
    expect(retail).not.toHaveProperty('listingType')
    expect(retail).not.toHaveProperty('listingName')
  })

  it('limits to 5 addresses, keeping every listing of each', async () => {
    properties.push(
      ...[1, 2, 3, 4, 5].map((n) =>
        makeProperty({ id: 200 + n, address: `${n} Laurens St`, ...forSale }),
      ),
    )
    try {
      const suggestions = await suggest('Aiken')
      const addresses = new Set(suggestions.map((s) => s.fullAddress))

      expect(addresses.size).toBe(5)
      // 642 York and 116 Courthouse come first and keep both of their listings
      expect(suggestions.filter((s) => s.mainText === '642 York Street Northeast')).toHaveLength(2)
      expect(suggestions.filter((s) => s.mainText === '116 Courthouse Sq')).toHaveLength(2)
    } finally {
      properties.splice(-5)
    }
  })

  it('only suggests lease listings when filtered to lease', async () => {
    const suggestions = await suggest('642 York', { saleOrLease: 'lease' })

    expect(suggestions.map((s) => s.propertySlug)).toEqual(['642-york-street-northeast-for-lease'])
    expect(suggestions[0]).not.toHaveProperty('listingType')
  })
})
