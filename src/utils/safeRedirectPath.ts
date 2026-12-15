const BASE = 'http://same-site.invalid'

/**
 * Turn an untrusted `?path=` value into a path on this site, so a redirect to it
 * cannot leave the site (open redirect). Anything else becomes `fallback`.
 *
 * Prefix checks are not enough: browsers drop tabs and newlines from URLs and read
 * `\` as `/`, so `/\t/evil.com` or `/\evil.com` would still land on evil.com. The
 * value is therefore resolved the way a browser would, and only kept when it stays
 * on the same origin.
 */
export function safeRedirectPath(raw: string | null | undefined, fallback = '/'): string {
  if (!raw) return fallback
  let url: URL
  try {
    url = new URL(raw, BASE)
  } catch {
    return fallback
  }
  if (url.origin !== BASE) return fallback
  // Path normalisation can still produce a leading `//` (e.g. `/.//evil.com`), which a
  // browser would read as another host: keep a single leading slash.
  return `/${url.pathname.replace(/^\/+/, '')}${url.search}${url.hash}`
}
