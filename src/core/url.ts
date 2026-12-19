/**
 * URLs that count as the new tab page, normalized (docs/spec.md's Special
 * Cases).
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

/** the URL an empty file opens. */
export const emptyFileURL = 'chrome://newtab/'

export function isNewTab(url: string): boolean {
  return newTabURLs.has(url)
}

/** whether text is a URL the format accepts: no whitespace, and parseable. */
export function isURL(text: string): boolean {
  return !/\s/.test(text) && URL.canParse(text)
}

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
  return URL.canParse(encoded) ? new URL(encoded).href : undefined
}

/** host hint for E1 and E2: a first word with a dot between characters. */
export function looksLikeHost(word: string): boolean {
  return /[^.\s]\.[^.\s]/.test(word)
}
