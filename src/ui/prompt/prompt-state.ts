import {confirmScope} from '../../worker/confirm-scope.ts'
import type {Confirmation} from '../../worker/store.ts'

/**
 * what a prompt page showing one question does with the question pending now:
 * the worker rebuilds it on each read, eg with a retitled tab's new title, and
 * may replace it, eg with a newer file edit's, or answer or drop it. a click
 * answers the pending question when it covers what the page shows, whatever
 * the titles; otherwise the page shows the new one, and the click doesn't
 * count, since the window closing would cancel the new one unseen, which
 * unlinks the file. a replacement can share the hash, eg a Restore… and an
 * edit back to the backup's text, so the whole scope is compared.
 */
export function readPromptPage(
  shown: Readonly<Confirmation>,
  pending: Readonly<Confirmation> | undefined
): 'Answer' | 'Update' | 'Close' {
  if (!pending) return 'Close'
  return confirmScope(pending) === confirmScope(shown) ? 'Answer' : 'Update'
}

/**
 * whether a key activates a closing line, which is a div so its text still
 * selects: the keys a `<button>` answers.
 */
export function activatesButton(key: string): boolean {
  return key === 'Enter' || key === ' '
}
