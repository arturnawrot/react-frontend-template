import { draftMode } from 'next/headers'
import { redirect } from 'next/navigation'
import { safeRedirectPath } from '@/utils/safeRedirectPath'

export const dynamic = 'force-dynamic'

/** Turn draft preview off and go back to the public version of the page. */
export async function GET(request: Request) {
  ;(await draftMode()).disable()

  // Only same-site paths, so this can't be used as an open redirect.
  redirect(safeRedirectPath(new URL(request.url).searchParams.get('path')))
}
