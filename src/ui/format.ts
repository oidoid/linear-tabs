import type {BackupChange} from '../core/backup-change.ts'
import type {ListLine} from '../core/listing.ts'
import {formatTime} from '../core/time.ts'
import type {
  Change,
  Confirmation,
  ConfirmOrigin,
  FirstApply,
  Problem
} from '../worker/store.ts'

/** what the options page knows about the sync, for its file line. */
export type FileState = {
  /** the linked file's name; undefined when no file is picked yet. */
  filename: string | undefined
  /**
   * linked, but the file can't sync, eg Chromium dropped access on a restart,
   * or the file moved.
   */
  lostAccess: boolean
  problems: Problem[]
  /** an error stopped syncing until it's resolved. */
  paused: boolean
  /** a big edit is waiting for an answer in the prompt window. */
  confirming: boolean
  /** syncing only by Read File… and Write File…. */
  manualSync: boolean
  /** the last sync in epoch millis, if any. */
  lastSyncAt: number | undefined
}

/** the options page's file line, saying whether syncing runs or why not. */
/**
 * text whose file name shows bold and preformatted: a page renders name as
 * <strong><code>, code, such as an extension, as plain <code>, and a problem in
 * its color.
 */
export type FileStatus = (
  string | {name: string} | {code: string} | ProblemText
)[]

/** text that reports a problem. */
export type ProblemText = {
  /**
   * Error when syncing can't work, and Warning when it works but something is
   * off or lost.
   */
  problem: 'Error' | 'Warning'
  parts: FileStatus
}

/**
 * a file button's state and its visible tip. a control has a visible
 * description or a hover title, never both, so these have no title.
 */
export type FileButton = {
  disabled: boolean
  tip: string
}

export type FileButtonID = (typeof fileButtonIDs)[number]

/** a part of a backup's Diff cell. */
export type ChangePart = {
  text: string
  /** Added shows green, Removed red, Warning amber, and undefined plain. */
  sign: 'Added' | 'Removed' | 'Warning' | undefined
}

/** the buttons that act on the file, top to bottom, by element ID. */
export const fileButtonIDs = [
  'open',
  'create',
  'view',
  'read',
  'write',
  'unlink'
] as const

/** the options page's error for what couldn't be stored, or read. */
export const unstoredMsg: string =
  "Chromium can't read or save what Linear Tabs stores, so nothing syncs " +
  'until it can. The reason is in Open Extension Details, under Errors.'

/** the tip of a button that needs a file. */
export const noFileTip: string = 'Open or create a file first.'

/** the tip of Read File… and Write File… while manual sync is off. */
export const manualSyncOffTip: string = 'Turn on manual sync to use.'

/**
 * the tip beside Open Extension Details, by whether the setting is on. the
 * HTML has the Off one, which reads fine either way, should the first render
 * fail.
 */
export const fileURLsTips: {readonly [state in 'On' | 'Off']: string} = {
  On: '"Allow access to file URLs" enabled to open file: tabs.',
  Off: 'Enable "Allow access to file URLs" to open file: tabs.'
}

/** without it, access is only for this visit. */
const everyVisitTip: string =
  'Choose "Allow on every visit" when asked, or syncing stops when this page closes.'

/**
 * hover text for each button whose effect isn't obvious, by element ID, or
 * by role for the backup rows' and prompt window's buttons. the File
 * section's are formatFileButtons()'s.
 */
export const buttonTitles = {
  backupView: "Show this backup's text.",
  backupHide: "Hide this backup's text.",
  backupDiff:
    'Show how this backup differs from the one before it: - lines it no longer had, + lines it added.',
  backupHideDiff: 'Hide the differences.',
  backupNoDiff: 'No earlier backup to compare with.',
  currentView: "Show the file's text.",
  currentHide: "Hide the file's text.",
  currentDiff:
    'Show how the file differs from the newest backup: - lines it no longer has, + lines it added.',
  restore:
    "Write this backup's text to the file, after backing up its current text, and change the browser to match. Asks first, showing what would close and open.",
  restoreUnsaved:
    "Write this backup's text to the file without saving its current text, since backups are off, and change the browser to match. Asks first, showing what would close and open.",
  restoreNoFile: 'Open or create a file first.'
} as const

export function formatSize(bytes: number): string {
  return bytes < 1_024 ? `${bytes} B` : `${(bytes / 1_024).toFixed(1)} KB`
}

export function formatFileStatus(state: Readonly<FileState>): FileStatus {
  const name = state.filename
  if (name == null)
    return [
      {
        problem: 'Error',
        parts: [
          'No file picked. Open or create a ',
          {code: '.tabs'},
          ' file to sync.'
        ]
      }
    ]
  const file = {name}
  const when = state.lastSyncAt && formatTime(state.lastSyncAt)
  const last = when ? [` Last synced ${when}.`] : []
  if (state.lostAccess)
    return [
      {
        problem: 'Error',
        parts: [file, ' lost access: Open File… to pick it again.']
      },
      ...last
    ]
  if (state.paused)
    return [
      {problem: 'Error', parts: [file, ' paused: fix the errors below.']},
      ...last
    ]
  if (state.confirming)
    return [
      file,
      ' waiting: answer the question in the prompt window.',
      ...last
    ]
  const errors: FileStatus = state.problems.length
    ? [', ', {problem: 'Error', parts: ['with the errors below']}]
    : []
  if (state.manualSync)
    return [
      file,
      ' syncs only when you press Read File… or Write File…',
      ...errors,
      `.${when ? ` Last synced ${when}.` : ' Not synced yet.'}`
    ]
  return when
    ? [file, ` last synced ${when}`, ...errors, '.']
    : ['Syncing ', file, ...errors, '.']
}

/** a status as plaintext. */
export function statusText(stat: FileStatus): string {
  return stat
    .map(part => {
      if (typeof part === 'string') return part
      if ('problem' in part) return statusText(part.parts)
      return 'name' in part ? part.name : part.code
    })
    .join('')
}

/** text as nodes; the name is a text node, so it can't inject markup. */
export function statusNodes(stat: FileStatus, doc: Document): Node[] {
  return stat.map(part => {
    if (typeof part === 'string') return doc.createTextNode(part)
    if ('problem' in part) {
      const span = doc.createElement('span')
      span.className = part.problem.toLowerCase()
      span.append(...statusNodes(part.parts, doc))
      return span
    }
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
 * the File section's rows, each a button and its tip, always all shown. a
 * button that can't be used says why: Read File… and Write File… need sync
 * manual sync on, which they say first, and a file, as View File does.
 */
export function formatFileButtons(
  filename: string | undefined,
  manualSync: boolean,
  /** whether a handle is stored, usable or not. */
  linked: boolean
): {readonly [id in FileButtonID]: FileButton} {
  const needsFile = (tip: string): FileButton =>
    filename == null ? {disabled: true, tip: noFileTip} : {disabled: false, tip}
  const manualSyncButton = (tip: string): FileButton =>
    manualSync ? needsFile(tip) : {disabled: true, tip: manualSyncOffTip}
  return {
    open: {
      disabled: false,
      tip: manualSync
        ? `Pick a .tabs file to link; nothing syncs until Read File… or ` +
          `Write File…. ${everyVisitTip}`
        : `Pick a .tabs file to sync; the browser updates if you confirm. ` +
          `${everyVisitTip}`
    },
    create: {
      disabled: false,
      tip:
        'Make a new .tabs file from your current tabs. Choose "Allow on ' +
        'every visit" for it too.'
    },
    view: needsFile("Show or hide the file's current text."),
    read: manualSyncButton(
      'Make the browser match the file, after you confirm.'
    ),
    write: manualSyncButton(
      'Write the browser to the file, after you confirm. Backs up the ' +
        "file's current text first, unless backups are disabled."
    ),
    // a link that can't sync, eg to a moved file, is the one most worth
    // forgetting, so only no link at all disables it.
    unlink: linked
      ? {
          disabled: false,
          tip: 'Stop syncing and forget the file. The file and backups stay.'
        }
      : {disabled: true, tip: noFileTip}
  }
}

/**
 * the Manual syncs only checkbox and its detail. turning it off reads the file
 * to ask what would change, so without access, Open File… comes first. both
 * details are about as long, so the page doesn't shift.
 */
export function formatManualSyncBox(
  manualSync: boolean,
  needsAccess: boolean
): {disabled: boolean; tip: string} {
  return manualSync && needsAccess
    ? {
        disabled: true,
        tip:
          'To turn this off, press Open File… first. Linear Tabs needs the ' +
          'file to ask before changing tabs.'
      }
    : {
        disabled: false,
        tip:
          'Nothing syncs on its own. Read File… updates the browser, and ' +
          'Write File… updates the tabs file.'
      }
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
 * the browser may still reorder tabs, as the Also list says.
 */
export function formatNoChanges(
  origin: Readonly<ConfirmOrigin>,
  firstApply: Readonly<FirstApply> | undefined
): FileStatus {
  if (origin.type === 'Restore' && !origin.parses)
    return [
      {
        problem: 'Error',
        parts: ['The backup has parse errors, so the browser stays as it is.']
      }
    ]
  if (origin.type === 'Write') return ["No changes: the file wouldn't change."]
  if (firstApply?.moves) return ['Nothing opens or closes.']
  return ["No changes: the browser wouldn't change."]
}

/**
 * a listed line's mark in words, for screen readers, which may skip a - or say
 * only "left arrow"; undefined for an unchanged line.
 */
export function formatMark(line: Readonly<ListLine>): string | undefined {
  if (line.mark === ' ') return
  if (line.mark === '→') return 'moves here'
  if (line.mark === '↔') return 'comes from another group'
  if (line.mark === '←') return 'leaves its group'
  const shows = line.kind === 'Tab' || line.kind === 'Window'
  if (line.mark === '-') return shows ? 'closes' : 'removed'
  return shows ? 'opens' : 'added'
}

/** the yes button's classes: red for Clear Backups…, blue for the rest. */
export function formatConfirmButtonClass(
  confirmation: Readonly<Confirmation>
): string {
  return confirmation.origin.type === 'ClearBackups'
    ? 'primary destructive'
    : 'primary'
}

/** the prompt window's line under the question. */
export function formatConfirmIntro(
  confirmation: Readonly<Confirmation>
): FileStatus {
  const {origin} = confirmation
  if (origin.type === 'ClearBackups')
    return ["This can't be undone. The file and the browser don't change."]
  if (origin.type === 'Restore') {
    const unsaved = origin.notUTF8
      ? "The file isn't UTF-8 and can't be read"
      : origin.backsUp
        ? undefined
        : 'Backups are off'
    return [
      'Restore writes the backup to ',
      {name: origin.filename},
      (unsaved ? '' : ", after backing up the file's current text") +
        (origin.parses ? ', and the browser changes to match it.' : '.'),
      ...(origin.parses
        ? []
        : [
            {
              problem: 'Error' as const,
              parts: [
                " It has parse errors, so syncing pauses until they're fixed."
              ]
            }
          ]),
      ...(unsaved ? [unsavedWarning(unsaved)] : []),
      ' Cancel changes nothing.'
    ]
  }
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
      ...(origin.backsUp
        ? ["'s text with the browser's, after backing it up."]
        : ["'s text with the browser's.", unsavedWarning('Backups are off')]),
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

/** Clear Backups…, disabled with nothing to clear, and its hover text. */
export function formatClearBackupsButton(count: number): {
  disabled: boolean
  title: string
} {
  return count
    ? {disabled: false, title: 'Delete every saved backup.'}
    : {disabled: true, title: 'No backups to clear.'}
}

/** a question's other changes, as the prompt window lists them under Also. */
export function formatOtherItems(firstApply: Readonly<FirstApply>): string[] {
  const {moves} = firstApply
  return moves
    ? [`Moves ${moves} ${moves === 1 ? 'tab or group' : 'tabs or groups'}.`]
    : []
}

/** a backup row's Restore… button: there's nothing to restore to without a file. */
export function formatRestoreButton(
  filename: string | undefined,
  backupsDisabled: boolean
): {disabled: boolean; title: string} {
  if (filename == null)
    return {disabled: true, title: buttonTitles.restoreNoFile}
  return {
    disabled: false,
    title: backupsDisabled ? buttonTitles.restoreUnsaved : buttonTitles.restore
  }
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
      return [{text: 'Errors', sign: 'Warning'}]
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

/** a sentence of the prompt window's intro. */
function unsavedWarning(reason: string): ProblemText {
  return {
    problem: 'Warning',
    parts: [` ${reason}, so the current text won't be saved first.`]
  }
}
