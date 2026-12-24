// Chromium losing its files of big stored values, in a real headless one.
import {afterAll, afterEach, beforeEach, expect, test} from 'bun:test'
import {strip} from '../strip.ts'
import {Chromium, killRunning, waitFor} from './chromium.ts'

const testTimeoutMillis: number = 60_000
/** random, so it's big even compressed, and Chromium stores it in a file. */
const note: string = `  ${Array.from({length: 4_000}, () => crypto.randomUUID()).join('')}\n`

let chromium: Chromium
beforeEach(async () => {
  chromium = await Chromium.launch({copyInstall: true})
  await chromium.setLocal('dontAskBigApplies', true)
  await chromium.pick(`about:blank\n${note}`)
  await openTab('a') // makes a backup.
  await chromium.waitForQuiet()
})
afterEach(async () => {
  await chromium[Symbol.asyncDispose]()
})
afterAll(killRunning)

test(
  'lost data: syncing goes on, and every lost value is stored again',
  async () => {
    await loseFiles()
    await openTab('b')
    expect(await chromium.readFile()).toInclude(note)
    expect(await readValue('local', 'rawBase')).toBe('string')
    expect(await readValue('session', 'commentsByTabID')).toBe('object')
  },
  testTimeoutMillis
)

test(
  'lost data: a save asks before it closes a tab',
  async () => {
    await loseFiles()
    await chromium.writeFile(strip`c`)
    await chromium.resume()
    const prompt = await chromium.attach('prompt.html')
    expect(
      await chromium.evalIn(
        prompt,
        `document.getElementById('changes').textContent`
      )
    ).toInclude('https://a.test/')
    expect((await chromium.tabs()).flat()).toContain('https://a.test/')
  },
  testTimeoutMillis
)

/** deletes the files as they'd go missing, and checks that Chromium says so. */
async function loseFiles(): Promise<void> {
  await Bun.$`find ${chromium.profile}/Default/IndexedDB -path ${'*.blob/*'} -type f -delete`
  expect(await readValue('local', 'rawBase')).toBe('NotReadableError')
  expect(await readValue('session', 'commentsByTabID')).toBe('NotReadableError')
}

/** opens a tab, and waits for its line in the file. */
async function openTab(name: string): Promise<void> {
  const url = `https://${name}.test/`
  await chromium.evalPage(
    `chrome.windows.getAll({windowTypes: ['normal']}).then(([win]) => chrome.tabs.create({windowId: win.id, url: '${url}'}))`
  )
  await waitFor(
    async () => (await chromium.readFile()).includes(url) || undefined,
    `${url} in the file`
  )
}

/** a stored value's type, or the name of the error reading it. */
async function readValue(store: string, key: string): Promise<unknown> {
  return await chromium.evalPage(`new Promise(resolve => {
    const req = indexedDB.open('linear-tabs')
    req.onsuccess = () => {
      const get = req.result.transaction('${store}').objectStore('${store}').get('${key}')
      get.onsuccess = () => resolve(typeof get.result)
      get.onerror = () => resolve(get.error.name)
    }
  })`)
}
