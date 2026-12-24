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

/**
 * Chromium reports chrome://newtab/ while a new tab loads, then its real new
 * tab page, so any two new-tab URLs are the same page.
 */
export function sameTabURL(l: string, r: string): boolean {
  return l === r || (isNewTab(l) && isNewTab(r))
}

/** whether text is a URL the format accepts: no whitespace, and parseable. */
export function isURL(text: string): boolean {
  return !/\s/.test(text) && URL.canParse(text)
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
 * line, or undefined if it doesn't parse.
 */
export function parseURL(text: string): string | undefined {
  // encode first, since the parser strips leading and trailing spaces.
  const encoded = text.replace(
    /\s/g,
    char => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`
  )
  if (!URL.canParse(encoded)) return
  const url = new URL(encoded)
  // so a typed chrome://settings matches the chrome://settings/ Chromium
  // reports.
  if (chromiumSchemes.has(url.protocol) && url.host && !url.pathname)
    url.pathname = '/'
  return url.href
}

/**
 * a tab's title, or '' while it has none: Chromium then reports the URL as its
 * address bar shows it, or only the host once a page fails to load. the title
 * alone tells, since a tab's status may be complete before its title is set.
 */
export function readTitle(url: string, title: string): string {
  return isAddress(url, title) ? '' : title
}

/** whether text is a URL that's only a scheme, eg `data:` or `Work:`. */
export function isScheme(text: string): boolean {
  return /^[^:]+:$/.test(text) && isURL(text)
}

/** whether a title only spells the URL, its host, or its file's name. */
function isAddress(url: string, title: string): boolean {
  const {hostname, pathname, protocol} = new URL(url)
  if (protocol === 'file:')
    return title === decodeEscapes(pathname.split('/').at(-1)!)
  if (!/^https?:$/.test(protocol)) return spellURL(title) === spellURL(url)
  // parsing lowercases a host, but `Wiki` on http://wiki/ is a real title.
  if (/^[^/?#]*\p{Lu}/u.test(title)) return false
  const spelled = spellURL(
    /^https?:/.test(title) ? title : `${protocol}//${title}`
  )
  return (
    spelled === spellURL(url) ||
    spelled === spellURL(`${protocol}//${hostname}`)
  )
}

/** a URL in one spelling, without the parts the address bar leaves out. */
function spellURL(text: string): string {
  return decodeEscapes(parseURL(text) ?? text)
    .replace(/^https?:\/\/(?:[^/?#]*@)?(?:www\.)?/, '')
    .replace(/\/$/, '')
}

/** percent-decodes what's valid UTF-8, and leaves the rest. */
function decodeEscapes(text: string): string {
  return text.replace(/(?:%[\dA-F]{2})+/gi, escapes => {
    try {
      return decodeURIComponent(escapes)
    } catch {
      return escapes // not UTF-8, eg `%FF`.
    }
  })
}

/** host heuristic for E1 and E2: a first word with a dot between characters. */
export function isLikeHost(word: string): boolean {
  return /[^.\s]\.[^.\s]/.test(word)
}
