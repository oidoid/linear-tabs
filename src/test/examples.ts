import {expect, test} from 'bun:test'
import {parse} from '../core/parse.ts'
import {serialize} from '../core/serialize.ts'
import {fmtReading} from './reading.ts'

/**
 * a `.tabs` text with markers for characters that are invisible or ambiguous
 * in source: `⇥` a tab, `␣` a space, `␍` at a line's end a CR LF ending, and
 * `␄` at the end no final newline. every other line ends with LF, and the
 * first line break, after the backtick, is dropped. backslashes are literal.
 * text can sit at its code's indent: the closing backtick's is cut from every
 * line.
 */
export function tabs(strings: TemplateStringsArray): string {
  // Bun 1.4.5's raw strings escape non-ASCII characters as \uXXXX, so
  // decode them; no test text holds a literal backslash-u.
  const raw = String.raw(strings).replace(
    /\\u([0-9a-fA-F]{4})/g,
    (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))
  )
  const indent = /\n( *)$/.exec(raw)?.[1] ?? ''
  return readMarkers(raw.replaceAll(`\n${indent}`, '\n').replace(/^\n/, ''))
}

/** turns markers into the characters they stand for. */
export function readMarkers(text: string): string {
  return text
    .replaceAll('⇥', '\t')
    .replaceAll('␣', ' ')
    .replaceAll('␍\n', '\r\n')
    .replace(/␄\n$/, '')
}

/**
 * tests a `.tabs` text's parse and write-back against what the test wants.
 * @arg name the test's name, `<area>: <case>`.
 * @arg text the file's text, from tabs``.
 * @arg reading the parse in the reading notation (`fmtReading()`), from
 *   tabs``: the tree, or the errors for a failed parse.
 * @arg written what a valid text writes back as; omitted, the text itself,
 *   normalized.
 */
export function example(
  name: string,
  text: string,
  reading: string,
  written?: string
): void {
  test(name, () => expectExample(text, reading, written))
}

/** tests that a canonical text parses and writes back byte for byte. */
export function roundTrip(name: string, text: string): void {
  test(name, () => {
    const result = parse(text)
    if (result.type === 'Failed') throw Error(fmtReading(result))
    expect(serialize(result)).toBe(text)
  })
}

export function expectExample(
  text: string,
  reading: string,
  written: string | undefined
): void {
  const result = parse(text)
  expect(fmtReading(result)).toBe(reading.replace(/\n$/, ''))
  if (result.type === 'Doc')
    expect(serialize(result)).toBe(written ?? normalize(text))
}

/**
 * drops leading and trailing blank lines, and makes every ending and indent
 * level the detected one: the more common, or LF and two spaces on a tie or
 * none.
 */
export function normalize(text: string): string {
  const lines = text.split(/(?<=\n)/)
  const lf = lines.filter(ln => /(?:^|[^\r])\n$/.test(ln)).length
  const crlf = lines.filter(ln => ln.endsWith('\r\n')).length
  const eol = crlf > lf ? '\r\n' : '\n'
  const content = lines.map(ln => ln.replace(/\r?\n$/, ''))
  const first = content.findIndex(ln => !/^[ \t]*$/.test(ln))
  if (first === -1) return ''
  // at least the line at first is non-blank, so last >= first.
  const last = content.findLastIndex(ln => !/^[ \t]*$/.test(ln))
  const eof = lines[last]!.endsWith('\n')
  const kept = content.slice(first, last + 1)
  const tabs = kept.filter(ln => ln.startsWith('\t')).length
  const spaces = kept.filter(ln => ln.startsWith('  ')).length
  const unit = tabs > spaces ? '\t' : '  '
  const indented = kept.map(ln =>
    /^[ \t]*$/.test(ln)
      ? ln
      : ln.replace(/^(?:\t| {2})+/, levels =>
          unit.repeat(levels.replace(/ {2}/g, '\t').length)
        )
  )
  return indented.join(eol) + (eof ? eol : '')
}
