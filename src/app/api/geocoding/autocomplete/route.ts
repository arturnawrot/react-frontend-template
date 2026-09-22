import { NextRequest, NextResponse } from 'next/server'
import type { AddressSuggestion } from '@/components/LocationSearchSuggestion/LocationSearchSuggestion'
import { buildoutApi, filterProperties, type BuildoutProperty, type PropertyFilters } from '@/utils/buildout-api'

const MAX_ADDRESSES = 5

/** Same wording as the For Sale / For Lease badges on property cards */
function listingTypeLabel(property: BuildoutProperty): string | undefined {
  const forSale = property.sale && property.sale_listing_published
  const forLease = property.lease && property.lease_listing_published
  if (forSale && forLease) return 'For Sale or Lease'
  if (forSale) return 'For Sale'
  if (forLease) return 'For Lease'
  return undefined
}

/**
 * Address autocomplete API endpoint
 * Uses Buildout API to search properties and suggest up to 5 addresses. An address with
 * several listings (e.g. separate sale and lease listings) gets one suggestion per listing,
 * labeled so they can be told apart, each linking to its own property page.
 */
export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams
    const query = searchParams.get('query')

    if (!query || query.trim().length < 2) {
      return NextResponse.json({
        success: false,
        error: 'Query must be at least 2 characters',
      }, { status: 400 })
    }

    // Get all properties from Buildout API
    const allPropertiesResponse = await buildoutApi.getAllProperties()

    // Filter properties using the search query (this handles address, city, state, zip matching)
    const saleOrLease = searchParams.get('saleOrLease') as 'sale' | 'lease' | null
    const filters: PropertyFilters = {
      search: query,
      ...(saleOrLease && { saleOrLease }),
    }
    const filteredProperties = filterProperties(allPropertiesResponse.properties, filters)

    // Group listings by full address, keeping the first MAX_ADDRESSES addresses found
    const listingsByAddress = new Map<string, BuildoutProperty[]>()

    for (const property of filteredProperties.slice(0, 50)) {
      if (!property.address) continue

      const fullAddress = [property.address, property.city, property.state, property.zip]
        .filter(Boolean)
        .join(', ')

      const listings = listingsByAddress.get(fullAddress)
      if (listings) {
        listings.push(property)
      } else if (listingsByAddress.size < MAX_ADDRESSES) {
        listingsByAddress.set(fullAddress, [property])
      }
    }

    // One suggestion per listing, so every listing at a shared address is reachable
    const suggestions: AddressSuggestion[] = []

    for (const [fullAddress, listings] of listingsByAddress) {
      for (const property of listings) {
        const secondaryText = [property.city, property.state, property.zip]
          .filter(Boolean)
          .join(', ')

        suggestions.push({
          id: `buildout-${property.id}`,
          mainText: property.address,
          secondaryText: secondaryText || 'USA',
          fullAddress,
          propertySlug: property.slug,
          // Only needed to tell apart several listings at the same address
          ...(listings.length > 1 && {
            listingType: listingTypeLabel(property),
            listingName: property.name?.trim() || undefined,
          }),
        })
      }
    }

    return NextResponse.json({
      success: true,
      suggestions,
    })
  } catch (error) {
    console.error('Error in autocomplete API:', error)
    
    // Return empty suggestions on error
    return NextResponse.json({
      success: true,
      suggestions: [],
    })
  }
}


