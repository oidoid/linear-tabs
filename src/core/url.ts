/**
 * URLs that count as the new tab page, as the browser reports them
 * (docs/spec.md's Special Cases). Chromium treats its own schemes as standard,
 * so it adds a slash after the host; `URL` treats them as opaque and doesn't.
 */
const newTabURLs: ReadonlySet<string> = new Set([
  'chrome://newtab/',
  'chrome://new-tab-page/',
  // Chromium's, when the default search engine isn't Google.
  'chrome://new-tab-page-third-party/',
  'about:blank',
  'edge://newtab/',
  'brave://newtab/'
])

/**
 * the URL a new tab is written as, and an empty file reads as: any browser's
 * blank page, where chrome://newtab/ is Chromium's own. a new tab opens with
 * no URL anyway, so the browser shows its own new tab page.
 */
export const newTabURL: string = 'about:blank'

/** a file's `chrome://newtab` counts too, since `URL` leaves off the slash. */
export function isNewTab(url: string): boolean {
  return newTabURLs.has(url) || newTabURLs.has(`${url}/`)
}

/** whether text is a URL the format accepts: no whitespace, and parseable. */
export function isURL(text: string): boolean {
  return !/\s/.test(text) && parseURL(text) != null
}

/**
 * Chromium's own schemes, which it treats as standard, so it adds a slash
 * after the host; `URL` treats them as opaque and doesn't.
 */
const chromiumSchemes: ReadonlySet<string> = new Set([
  'brave:',
  'chrome:',
  'chrome-extension:',
  'chrome-untrusted:',
  'devtools:',
  'edge:',
  'isolated-app:'
])

/**
 * normalized form, with whitespace percent-encoded so the URL fits on a tab
 * line, or undefined if it doesn't parse. a URL needs a nonwhitespace character
 * right after its scheme's colon, so the first word of `Work: Q3` isn't one.
 */
export function parseURL(text: string): string | undefined {
  // encode first, since the parser strips leading and trailing spaces.
  const encoded = text.replace(
    /\s/g,
    char => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`
  )
  if (!URL.canParse(encoded)) return
  const url = new URL(encoded)
  // `File:` is only a scheme too, though `URL` reads it as file:///.
  if (url.href === url.protocol || encoded.toLowerCase() === url.protocol)
    return
  // so a typed chrome://settings matches the chrome://settings/ Chromium
  // reports.
  if (chromiumSchemes.has(url.protocol) && url.host && !url.pathname)
    url.pathname = '/'
  return url.href
}

/** host heuristic for E1 and E2: a first word with a dot between characters. */
export function isLikeHost(word: string): boolean {
  return /[^.\s]\.[^.\s]/.test(word)
}
