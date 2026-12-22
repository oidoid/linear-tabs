// what differs in a packed build, as the store's is, from the unpacked one the
// other tests load.
import {afterAll, expect, test} from 'bun:test'
import {Chromium, killRunning, waitFor} from './chromium.ts'

const testTimeoutMillis: number = 60_000
const licenseURL: string = new URL('../../../license.text', import.meta.url)
  .href

afterAll(killRunning)

test(
  'packed: a file: line opens only once "Allow access to file URLs", which ' +
    "Chromium shows in the extension's details, is on",
  async () => {
    await using chromium = await Chromium.launch({packed: true})
    await chromium.pick('about:version\n')
    // the first apply asks, as it closes the starting tab.
    const prompt = await chromium.attach('prompt.html')
    await waitFor(
      async () =>
        ((await chromium.evalIn(
          prompt,
          `(yes => !yes.disabled && (yes.click(), true))(document.getElementById('yes'))`
        )) as boolean) || undefined,
      'the Apply button'
    )
    await waitFor(
      async () => !(await chromium.hasPage('prompt.html')) || undefined,
      'the prompt to close'
    )
    const text = `about:version\n${licenseURL}\n`
    await save(chromium, text)
    const problems = await waitFor(async () => {
      const problems = (await chromium.status())?.problems
      return problems?.length ? problems : undefined
    }, 'the error')
    expect(problems.map(problem => problem.type)).toStrictEqual(['FileURL'])
    expect((await chromium.tabs()).flat()).not.toContain(licenseURL)

    // paused, so a tab change doesn't write over the line.
    expect(await chromium.readFile()).toBe(text)

    // the button's window is a popup, which syncing ignores.
    const details = `chrome://extensions/?id=${chromium.extensionID}`
    await chromium.click(chromium.page, '#extension-details')
    await chromium.attach(details)
    await chromium.waitForQuiet()
    expect((await chromium.tabs()).flat()).not.toContain(details)
    await chromium.closePage(details)

    // the reload that turning it on causes resumes, with no other edit.
    await chromium.allowFileURLs()
    await waitFor(
      async () =>
        (await chromium.tabs()).flat().includes(licenseURL) || undefined,
      'the file: tab'
    )
    await waitFor(
      async () => (await chromium.status())?.problems.length === 0 || undefined,
      'the error to clear'
    )
    expect(await chromium.readFile()).toContain(licenseURL)
  },
  testTimeoutMillis
)

/** edits the file as an editor does, then returns to Chromium. */
async function save(chromium: Chromium, text: string): Promise<void> {
  await chromium.waitForQuiet()
  await chromium.writeFile(text)
  await chromium.resume()
}
