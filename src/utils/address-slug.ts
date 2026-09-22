/**
 * Utility functions for converting property addresses to URL-friendly slugs
 */

/**
 * Converts a property address to a URL-friendly slug
 * Example: "105 Lancaster St SW" -> "105-lancaster-st-sw"
 */
export function addressToSlug(address: string): string {
  return address
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '') // Remove special characters
    .replace(/\s+/g, '-') // Replace spaces with hyphens
    .replace(/-+/g, '-') // Replace multiple hyphens with single hyphen
    .replace(/^-|-$/g, '') // Remove leading/trailing hyphens
}

/** Minimal property fields needed to build a /property/[slug] URL */
export interface SluggableProperty {
  id: number
  address?: string | null
  name?: string | null
  sale?: boolean | null
  lease?: boolean | null
}

type ListingTypeSuffix = 'for-sale' | 'for-lease'

/**
 * Slug from the property's address (falls back to name, then id).
 * Every Buildout record at the same address shares this base slug.
 */
export function propertyBaseSlug(property: SluggableProperty): string {
  return addressToSlug(property.address || property.name || '') || String(property.id)
}

function listingTypeSuffix(property: SluggableProperty): ListingTypeSuffix | null {
  if (property.sale && !property.lease) return 'for-sale'
  if (property.lease && !property.sale) return 'for-lease'
  return null
}

/**
 * Every slug that should resolve to this property: its base slug, the id-suffixed slug,
 * and the listing-type-suffixed slug(s). Keeps URLs working when an address gains or
 * loses a second listing and the property's current slug changes.
 */
export function propertySlugAliases(property: SluggableProperty): string[] {
  const base = propertyBaseSlug(property)
  const aliases = [base, `${base}-${property.id}`]
  if (property.sale) aliases.push(`${base}-for-sale`)
  if (property.lease) aliases.push(`${base}-for-lease`)
  return aliases
}

/**
 * Builds a unique URL slug for every property, keyed by property id.
 *
 * A property whose address is unique keeps the plain address slug. When Buildout has
 * several records at one address (e.g. separate sale and lease listings of the same
 * building), each gets a suffix: "-for-sale" / "-for-lease" when that tells them apart,
 * otherwise the Buildout id.
 */
export function buildPropertySlugs(properties: SluggableProperty[]): Map<number, string> {
  const groups = new Map<string, SluggableProperty[]>()
  for (const property of properties) {
    const base = propertyBaseSlug(property)
    const group = groups.get(base)
    if (group) group.push(property)
    else groups.set(base, [property])
  }

  const slugs = new Map<number, string>()
  for (const [base, group] of groups) {
    if (group.length === 1) {
      slugs.set(group[0].id, base)
      continue
    }

    const suffixCounts = new Map<ListingTypeSuffix, number>()
    for (const property of group) {
      const suffix = listingTypeSuffix(property)
      if (suffix) suffixCounts.set(suffix, (suffixCounts.get(suffix) ?? 0) + 1)
    }

    for (const property of group) {
      const suffix = listingTypeSuffix(property)
      slugs.set(
        property.id,
        suffix && suffixCounts.get(suffix) === 1 ? `${base}-${suffix}` : `${base}-${property.id}`,
      )
    }
  }

  return slugs
}

/**
 * Converts a slug back to a normalized address format
 * This is approximate and may not perfectly match the original
 */
export function slugToAddress(slug: string): string {
  return slug
    .split('-')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

