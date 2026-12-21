export type FocusReport = keyof typeof focusReports

/**
 * which focus changes Chromium reports, as a test names them: with the
 * toolbar focused it reports both, and with a page focused neither
 * (https://issues.chromium.org/issues/41116352).
 */
export const focusReports = {
  Reported: 'leaving and returning reported',
  ReturnReported: 'only returning reported',
  Unreported: 'neither reported, as with a page focused'
} as const
