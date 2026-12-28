// Chromium's own prompts, which aren't pages, so the DevTools protocol misses
// them. its UI DevTools, which inspects Chromium's own interface, gives each
// button's text and place, so a test needn't know where a prompt opens.
import {join} from 'node:path'
import type {Chromium} from './chromium.ts'
import {waitFor} from './chromium.ts'
import type {HiddenDisplay} from './hidden-display.ts'

/** a button by its text, with its center on the screen. */
type Button = {text: string; x: number; y: number}

/** a view, widget, or window. */
type UINode = {
  nodeId: number
  nodeName: string
  /** names and values in turn; the first value is the class or name. */
  attributes?: string[]
  children?: UINode[]
}

type UIResponse = {
  id: number
  result?: {
    root?: UINode
    matchedCSSRules?: {
      rule: {style: {cssProperties: {name: string; value: string}[]}}
    }[]
  }
  error?: {message: string}
}

type UIProps = {[name: string]: string}

/** Chromium's flag to launch with, on any free port. */
export const nativePromptsArg: string = '--enable-ui-devtools=0'

/**
 * clicks a button of the prompt showing, and waits for the prompt to close.
 * Chromium ignores a click on a prompt that just opened, so this clicks again
 * until then.
 */
export async function clickPromptButton(
  chromium: Chromium,
  display: Readonly<Pick<HiddenDisplay, 'click'>>,
  text: string
): Promise<void> {
  const find = async (): Promise<Button | undefined> =>
    (await readPromptButtons(chromium)).find(button => button.text === text)
  await waitFor(async () => {
    const button = await find()
    if (!button) return true
    await display.click(button.x, button.y)
    // not clicked again while it closes, or the click could land on the page.
    return await waitFor(
      async () => !(await find()),
      `${text} to close its prompt`,
      1000
    )
  }, `${text} to be clicked`)
}

/** the buttons of whichever prompts show, or none. */
export async function readPromptButtons(chromium: Chromium): Promise<Button[]> {
  await using ui = await UIDevTools.new(chromium.profile)
  return await ui.promptButtons()
}

/** a connection to Chromium's UI DevTools. */
class UIDevTools {
  static async new(profile: string): Promise<UIDevTools> {
    const file = Bun.file(join(profile, 'UIDevToolsActivePort'))
    const port = (await file.text()).split('\n')[0]
    const ws = new WebSocket(`ws://127.0.0.1:${port}/0`)
    const opened = Promise.withResolvers<void>()
    ws.addEventListener('open', () => opened.resolve())
    ws.addEventListener('error', () =>
      opened.reject(Error(`no UI DevTools on port ${port}`))
    )
    await opened.promise
    const ui = new UIDevTools(ws)
    await ui.#send('DOM.enable', {})
    await ui.#send('CSS.enable', {})
    return ui
  }

  #nextID: number = 1
  readonly #ws: WebSocket

  private constructor(ws: WebSocket) {
    this.#ws = ws
  }

  async promptButtons(): Promise<Button[]> {
    const {root} = await this.#send('DOM.getDocument', {})
    if (!root) throw Error('no UI DevTools document')
    const buttons: Button[] = []
    for (const win of root.children ?? [])
      await this.#addPromptButtons(win, 0, 0, buttons)
    return buttons
  }

  async [Symbol.asyncDispose](): Promise<void> {
    const closed = Promise.withResolvers<void>()
    this.#ws.addEventListener('close', () => closed.resolve())
    this.#ws.close()
    await closed.promise
  }

  /** adds the buttons under a node, whose parent is at x and y on the screen. */
  async #addPromptButtons(
    node: Readonly<UINode>,
    x: number,
    y: number,
    buttons: Button[]
  ): Promise<void> {
    const name = node.attributes?.[1] ?? ''
    // the browser's own toolbar and tabs, hundreds of views.
    if (name === 'BrowserRootView') return
    if (node.nodeName === 'View') {
      const props = await this.#readProps(node)
      if (props['Visible'] !== 'true') return
      x += Number(props['X'])
      y += Number(props['Y'])
      if (name === 'MdTextButton') {
        const label = node.children?.find(
          child => child.attributes?.[1] === 'LabelButtonLabel'
        )
        if (!label) throw Error('a prompt button has no label')
        buttons.push({
          text: (await this.#readProps(label))['Text'] ?? '',
          x: x + Math.trunc(Number(props['Width']) / 2),
          y: y + Math.trunc(Number(props['Height']) / 2)
        })
        return
      }
    } else if (node.nodeName === 'Widget') {
      const props = await this.#readProps(node)
      if (props['Visible'] !== 'true') return
      // a widget's place is on the screen, and its views' are in their parents.
      x = Number(props['X'])
      y = Number(props['Y'])
    }
    for (const child of node.children ?? [])
      await this.#addPromptButtons(child, x, y, buttons)
  }

  async #readProps(node: Readonly<UINode>): Promise<UIProps> {
    const {matchedCSSRules} = await this.#send('CSS.getMatchedStylesForNode', {
      nodeId: node.nodeId
    })
    const props: UIProps = {}
    for (const {rule} of matchedCSSRules ?? [])
      for (const {name, value} of rule.style.cssProperties) props[name] = value
    return props
  }

  async #send(
    method: string,
    params: object
  ): Promise<NonNullable<UIResponse['result']>> {
    const id = this.#nextID++
    const answered = Promise.withResolvers<UIResponse>()
    const onMessage = (ev: MessageEvent): void => {
      const rsp = JSON.parse(String(ev.data)) as UIResponse
      if (rsp.id === id) answered.resolve(rsp)
    }
    this.#ws.addEventListener('message', onMessage)
    this.#ws.send(JSON.stringify({id, method, params}))
    try {
      const rsp = await answered.promise
      if (rsp.error) throw Error(`${method}: ${rsp.error.message}`)
      return rsp.result ?? {}
    } finally {
      this.#ws.removeEventListener('message', onMessage)
    }
  }
}
