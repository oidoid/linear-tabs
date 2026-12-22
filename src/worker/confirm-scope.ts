import type {Confirmation} from './store.ts'

/**
 * what an answer to a question covers, as a key: the file version, what
 * asked, and which tabs and windows close, open, or move, but not the titles
 * shown,
 * which change under a waiting question, eg a tab's unread count. a pending
 * question is rebuilt on each read, so an answer with this key still answers
 * it after a retitle, but not after it changes what it applies.
 */
export function confirmScope(confirmation: Readonly<Confirmation>): string {
  const {lines, ...rest} = confirmation
  return JSON.stringify({
    ...rest,
    // context lines and a closing or moving line's text are the browser's
    // titles, as a new window's may be, from a tab moving there; any other
    // opening line's text is the file's.
    lines: lines
      .filter(ln => ln.mark !== ' ')
      .map(ln => ({
        mark: ln.mark,
        kind: ln.kind,
        text:
          ln.kind === 'Gap' ||
          ln.kind === 'Text' ||
          (ln.mark === '+' && ln.kind !== 'Window')
            ? ln.text
            : undefined,
        winID: 'winID' in ln ? ln.winID : undefined,
        tabID: 'tabID' in ln ? ln.tabID : undefined
      }))
  })
}
