import { buildoutApi } from '@/utils/buildout-api'
import type { BuildoutProperty } from '@/utils/buildout-api'
import { propertyBaseSlug } from '@/utils/address-slug'

/**
 * Resolves a legacy property redirect by matching a Buildout listing slug
 * (sale_listing_slug or lease_listing_slug).
 *
 * Returns the target path (e.g. "/property/105-lancaster-st-sw") or null if no match.
 */
export async function resolvePropertyRedirect(slug: string): Promise<string | null> {
  try {
    const allProperties = await buildoutApi.getAllProperties()
    const property = allProperties.properties.find(
      (p: BuildoutProperty) => p.sale_listing_slug === slug || p.lease_listing_slug === slug,
    )
    if (property?.slug) {
      return `/property/${property.slug}`
    }
  } catch { /* not found */ }

  return null
}

/**
 * Resolves a legacy property redirect by 7-digit Buildout property ID.
 *
 * Returns the target path or null if no match.
 */
export async function resolvePropertyIdRedirect(propertyId: string): Promise<string | null> {
  const match = propertyId.match(/\d{7}/)
  if (!match) return null

  try {
    // Prefer the full list: only it carries the unique slug (see buildPropertySlugs)
    const id = parseInt(match[0], 10)
    const allProperties = await buildoutApi.getAllProperties()
    const property =
      allProperties.properties.find((p: BuildoutProperty) => p.id === id) ??
      (await buildoutApi.getPropertyById(id))
    if (property) {
      return `/property/${property.slug || propertyBaseSlug(property)}`
    }
  } catch { /* not found */ }

  return null
}
