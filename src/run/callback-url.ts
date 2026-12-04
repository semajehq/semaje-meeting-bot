/** Joins the dispatch's callbackBaseUrl with an API path, keeping any path prefix on the base. */
export function callbackUrl(base: string, path: string): string {
  const u = new URL(base)
  u.search = ''
  u.hash = ''
  u.pathname = u.pathname.replace(/\/+$/, '') + path
  return u.toString()
}
