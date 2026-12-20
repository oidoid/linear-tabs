import type {BackupChange} from '../core/backup-change.ts'
import {formatTime} from '../core/time.ts'
import type {
  Change,
  Confirmation,
  ConfirmOrigin,
  FirstApply
} from '../worker/store.ts'

/**
 * text whose file name shows bold and preformatted: a page renders name as
 * <strong><code>, and code, such as an extension, as plain <code>.
 */
export type FileStatus = (string | {name: string} | {code: string})[]

/** a status as plaintext. */
export function statusText(stat: FileStatus): string {
  return stat
    .map(part =>
      typeof part === 'string' ? part : 'name' in part ? part.name : part.code
    )
    .join('')
}

/** text as nodes; the name is a text node, so it can't inject markup. */
export function statusNodes(stat: FileStatus, doc: Document): Node[] {
  return stat.map(part => {
    if (typeof part === 'string') return doc.createTextNode(part)
    if ('code' in part) {
      const code = doc.createElement('code')
      code.textContent = part.code
      return code
    }
    const strong = doc.createElement('strong')
    const code = strong.appendChild(doc.createElement('code'))
    code.textContent = part.name
    return strong
  })
}

/**
 * the prompt window's question and its yes button: Apply for any change to
 * the file or browser, and Delete for Clear Backups…, which can't be undone.
 */
export function formatConfirm(confirmation: Readonly<Confirmation>): {
  readonly question: FileStatus
  readonly button: string
} {
  const {closing, opening, firstApply, origin} = confirmation
  if (origin.type === 'ClearBackups')
    return {question: [formatClearBackups(origin.count)], button: 'Delete'}
  if (origin.type === 'Restore')
    return {
      question: [`Restore the backup from ${formatTime(origin.savedAt)}?`],
      button: 'Apply'
    }
  if (origin.type === 'Read')
    return {
      question: ['Make the browser match ', {name: origin.filename}, '?'],
      button: 'Apply'
    }
  if (origin.type === 'EndManualSync')
    return {
      question: [
        'Make the browser match ',
        {name: origin.filename},
        ' and sync on its own again?'
      ],
      button: 'Apply'
    }
  if (origin.type === 'Write')
    return {
      question: ['Write the browser to ', {name: origin.filename}, '?'],
      button: 'Apply'
    }
  if (firstApply)
    return {
      question: ['Apply ', {name: firstApply.filename}, ' to the browser?'],
      button: 'Apply'
    }
  if (closing && opening)
    return {
      question: [
        `Close ${formatChange(closing)} and open ${formatChange(opening)}?`
      ],
      button: 'Apply'
    }
  if (opening)
    return {question: [`Open ${formatChange(opening)}?`], button: 'Apply'}
  return {
    question: [`Close ${closing ? formatChange(closing) : 'tabs'}?`],
    button: 'Apply'
  }
}

/**
 * the prompt window's line in place of a diff, when nothing opens or closes:
 * a first apply may still move, pin, or group tabs, as its Also list says.
 */
export function formatNoChanges(
  origin: Readonly<ConfirmOrigin>,
  firstApply: Readonly<FirstApply> | undefined
): string {
  if (origin.type === 'Restore' && !origin.parses)
    return 'The backup has parse errors, so the browser stays as it is.'
  if (origin.type === 'Write') return "No changes: the file wouldn't change."
  if (firstApply && firstApply.moves + firstApply.pins + firstApply.groups)
    return 'Nothing opens or closes.'
  return "No changes: the browser wouldn't change."
}

/** the yes button's classes: red for Clear Backups…, blue for the rest. */
export function formatConfirmButtonClass(
  confirmation: Readonly<Confirmation>
): string {
  return confirmation.origin.type === 'ClearBackups'
    ? 'primary destructive'
    : 'primary'
}

/** the prompt window's line under the question (readme: Safety). */
export function formatConfirmIntro(
  confirmation: Readonly<Confirmation>
): FileStatus {
  const {origin} = confirmation
  if (origin.type === 'ClearBackups')
    return ["This can't be undone. The file and the browser don't change."]
  if (origin.type === 'Restore')
    return [
      'Restore writes the backup to ',
      {name: origin.filename},
      (origin.backsUp ? ", after backing up the file's current text" : '') +
        (origin.parses
          ? ', and the browser changes to match it.'
          : ". It has parse errors, so syncing pauses until they're fixed.") +
        (origin.backsUp
          ? ''
          : " Backups are off, so the current text won't be saved first.") +
        ' Cancel changes nothing.'
    ]
  if (origin.type === 'Read')
    return [
      'Read makes the browser match ',
      {name: origin.filename},
      ', then writes the file back in its usual form. Cancel changes nothing.'
    ]
  if (origin.type === 'EndManualSync')
    return [
      'Turning off manual sync makes the browser match ',
      {name: origin.filename},
      ' first, as at a browser start; after that, sync runs on its own. ' +
        'To keep the browser instead, Cancel and press Write File… first. ' +
        'Cancel changes nothing.'
    ]
  if (origin.type === 'Write')
    return [
      'Write replaces ',
      {name: origin.filename},
      origin.backsUp
        ? "'s text with the browser's, after backing it up."
        : "'s text with the browser's. Backups are off, so the current " +
          "text won't be saved first.",
      " The browser doesn't change. Cancel changes nothing."
    ]
  const cancel = [
    ' Cancel unsyncs the ',
    {name: origin.filename},
    ' file and changes nothing; open it again to resync.'
  ]
  return confirmation.firstApply
    ? [
        {name: confirmation.firstApply.filename},
        ' was just loaded, so Linear Tabs asks before making the browser ' +
          'match it.',
        ...cancel
      ]
    : ['Your file edit would make these changes.', ...cancel]
}

/**
 * windows first, as the list puts a window's heading before its tabs: "1 window
 * and 13 tabs".
 */
function formatChange(change: Readonly<Change>): string {
  return [
    change.wins && `${change.wins} ${change.wins === 1 ? 'window' : 'windows'}`,
    change.tabs && `${change.tabs} ${change.tabs === 1 ? 'tab' : 'tabs'}`
  ]
    .filter(Boolean)
    .join(' and ')
}

/** a list's label with its counts: "Closes · 1 window, 2 tabs". */
export function formatChangeLabel(
  verb: 'Closes' | 'Opens',
  change: Readonly<Change>
): string {
  return `${verb} ${formatChange(change).replace(' and ', ', ')}`
}

/**
 * the diff's label with both sides' counts: "Changes · Closes 1 tab · Opens 1
 * tab".
 */
export function formatChangesLabel(
  closing: Readonly<Change> | undefined,
  opening: Readonly<Change> | undefined
): string {
  return [
    'Changes',
    closing && formatChangeLabel('Closes', closing),
    opening && formatChangeLabel('Opens', opening)
  ]
    .filter(Boolean)
    .join(' · ')
}

/** the question before Clear Backups… deletes them all. */
export function formatClearBackups(count: number): string {
  return count === 1 ? 'Delete the 1 backup?' : `Delete all ${count} backups?`
}

/** a newly loaded file's other changes, as the prompt window lists them. */
export function formatOtherItems(firstApply: Readonly<FirstApply>): string[] {
  const items: string[] = []
  const tabs = (count: number): string =>
    `${count} ${count === 1 ? 'tab' : 'tabs'}`
  if (firstApply.moves)
    items.push(
      `Moves ${firstApply.moves} ` +
        `${firstApply.moves === 1 ? 'tab or group' : 'tabs or groups'}.`
    )
  if (firstApply.pins) items.push(`Pins or unpins ${tabs(firstApply.pins)}.`)
  if (firstApply.groups)
    items.push(
      `Groups, ungroups, or renames the groups of ${tabs(firstApply.groups)}.`
    )
  return items
}

/** a part of a backup's Diff cell. */
export type ChangePart = {
  text: string
  /** Added shows green, Removed red, and undefined plain. */
  sign: 'Added' | 'Removed' | undefined
}

/**
 * the Backups table's Diff cell, eg "+1/-3 Windows, +5/-1 Tabs": windows
 * first, a kind left out when neither count changed, and a zero kept so each
 * reads as a pair.
 */
export function formatBackupChange(
  change: Readonly<BackupChange>
): ChangePart[] {
  switch (change.type) {
    case 'Oldest':
      return [plain('—')]
    case 'Errors':
      return [plain('Errors')]
    case 'None':
      return [plain('No Changes')]
    case 'TextOnly':
      return [plain('Text Only')]
    case 'Rearranged':
      return [plain('Rearranged')]
    case 'Counts':
      return (
        [
          ['Windows', change.opened.wins, change.closed.wins],
          ['Tabs', change.opened.tabs, change.closed.tabs]
        ] as const
      )
        .filter(([, added, removed]) => added || removed)
        .flatMap(([kind, added, removed], i) => [
          ...(i ? [plain(', ')] : []),
          {text: `+${added}`, sign: 'Added' as const},
          plain('/'),
          {text: `-${removed}`, sign: 'Removed' as const},
          plain(` ${kind}`)
        ])
  }
}

function plain(text: string): ChangePart {
  return {text, sign: undefined}
}
