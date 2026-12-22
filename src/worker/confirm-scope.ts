import type {Confirmation} from './store.ts'

/**
 * what an answer to a question covers, as a key: the file version, what
 * asked, and which tabs and windows close or open, but not the titles shown,
 * which change under a waiting question, eg a tab's unread count. a pending
 * question is rebuilt on each read, so an answer with this key still answers
 * it after a retitle, but not after it changes what it applies.
 */
export function confirmScope(confirmation: Readonly<Confirmation>): string {
  const {lines, ...rest} = confirmation
  return JSON.stringify({
    ...rest,
    // context lines and a closing tab's, window's, or group's text are the
    // browser's titles; an opening line's text is the file's.
    lines: lines
      .filter(ln => ln.mark !== ' ')
      .map(ln => ({
        mark: ln.mark,
        kind: ln.kind,
        text:
          ln.mark === '-' && ln.kind !== 'Gap' && ln.kind !== 'Text'
            ? undefined
            : ln.text,
        winID: 'winID' in ln ? ln.winID : undefined,
        tabID: 'tabID' in ln ? ln.tabID : undefined
      }))
  })
}
