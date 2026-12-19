/**
 * a browser start, a reload, or a fresh install, by runtime.onInstalled's
 * reason (readme: Which Side Wins). Update in chrome://extensions, and
 * Chrome updating the extension, report 'update'; a browser update reports
 * 'chrome_update' at the browser's start, alongside runtime.onStartup.
 */
export function startKind(reason: string): 'Startup' | 'Reload' | 'Install' {
  if (reason === 'update') return 'Reload'
  if (reason === 'install') return 'Install'
  return 'Startup'
}
