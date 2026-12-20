import type {Confirmation} from '../../worker/store.ts'

/**
 * what a prompt page showing one question does now: the worker may have
 * replaced the question, eg with a newer file edit's, or answered or dropped
 * it. answering a replaced question is ignored, and the window closing then
 * cancels the new one unseen, which unlinks the file. a replacement can share
 * the hash, eg a Restore… and an edit back to the backup's text, or a re-read
 * of the same file with new lines, so the whole question is compared.
 */
export function readPromptPage(
  shown: Readonly<Confirmation>,
  pending: Readonly<Confirmation> | undefined
): 'Answer' | 'Reload' | 'Close' {
  if (!pending) return 'Close'
  return JSON.stringify(pending) === JSON.stringify(shown) ? 'Answer' : 'Reload'
}

/**
 * whether a key activates a closing line, which is a div so its text still
 * selects: the keys a `<button>` answers.
 */
export function activatesButton(key: string): boolean {
  return key === 'Enter' || key === ' '
}
