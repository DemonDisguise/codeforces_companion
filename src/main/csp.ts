export const PRODUCTION_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'"

/**
 * Directives that browsers ignore (and log console warnings/errors for) inside
 * `<meta http-equiv="Content-Security-Policy">`.
 */
const META_IGNORED_CSP_DIRECTIVES = new Set(['frame-ancestors', 'report-uri', 'sandbox'])

/**
 * Derives a `<meta>`-safe CSP string from a header CSP policy by omitting only
 * directives browsers ignore inside meta tags. Performs no other weakening.
 */
export function toMetaCspPolicy(csp: string): string {
  return csp
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) {
        return false
      }
      const directiveName = part.split(/\s+/)[0]?.toLowerCase() ?? ''
      return !META_IGNORED_CSP_DIRECTIVES.has(directiveName)
    })
    .join('; ')
}

export function getDevCsp(devUrl: string): string {
  const parsed = new URL(devUrl)
  const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:'
  const wsOrigin = `${wsProtocol}//${parsed.host}`
  // Allow only Vite's React Fast Refresh inline preamble hash in dev; never 'unsafe-inline'.
  const viteReactPreambleHash = "'sha256-Z2/iFzh9VMlVkEOar1f/oSHWwQk3ve1qk/C2WdsC4Xk='"
  return `default-src 'self'; script-src 'self' ${viteReactPreambleHash}; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self' ${wsOrigin}; object-src 'none'; base-uri 'self'; form-action 'none'`
}

export function buildContentSecurityPolicy(options: {
  isDev: boolean
  devUrl?: string | null
}): string {
  if (options.isDev && options.devUrl) {
    return getDevCsp(options.devUrl)
  }
  return PRODUCTION_CSP
}
