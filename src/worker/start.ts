export type StartKind = 'Startup' | 'Reload' | 'Install'

/**
 * a browser start, a reload, or a fresh install, by runtime.onInstalled's
 * reason, since a start takes the file whole and a reload merges. Update in
 * chrome://extensions, and Chromium updating the extension, report 'update'; a
 * browser update reports 'chrome_update' at the browser's start, alongside
 * runtime.onStartup.
 */
export function startKind(reason: string): StartKind {
  if (reason === 'update') return 'Reload'
  if (reason === 'install') return 'Install'
  return 'Startup'
}
