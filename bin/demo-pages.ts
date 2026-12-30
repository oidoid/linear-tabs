// the demo video's made-up tabs: example.com pages served by the script, so
// nothing reaches the network.

export type DemoPage = {
  url: string
  title: string
  /** the site's color, in degrees: its icon and the art on its page. */
  hue: number
  /** the page's text: an opening line, then a heading and text by turns. */
  text: readonly string[]
  /** a page it links to, which opens in a new tab. */
  link?: DemoPage
}

/** the tab opened as the video plays. */
export const mapPage: DemoPage = {
  url: 'https://maps.example.com/',
  title: 'Trail Map',
  hue: 190,
  text: [
    'Every path around the lake, and where to park.',
    'North Lot',
    'Forty spaces, and the closest to the beach.',
    'Fern Ridge Lot',
    'Smaller and shadier. It fills by nine on weekends.'
  ]
}

/**
 * tabs to keep, out of order. sorted by URL, their icons run A to Z and
 * through the rainbow, so a viewer sees the sort without reading.
 */
const kept: readonly DemoPage[] = [
  {
    url: 'https://news.example.com/',
    title: 'Ferry Returns',
    hue: 235,
    text: [
      'The island ferry is back in service after six weeks of repairs.',
      'Two Boats by Summer',
      'A second boat joins the route in June, with room for forty bikes.',
      'Market Moves Indoors',
      'Rain is likely Saturday, so look for the stalls in the old cannery.'
    ]
  },
  {
    url: 'https://garden.example.com/',
    title: 'Garden Planner',
    hue: 85,
    text: [
      'What to plant this week, bed by bed.',
      'Bed 1: Peas and Radishes',
      'Sow both now. The radishes come up first and mark the rows.',
      'Bed 2: Tomatoes',
      'Keep the seedlings inside until nights stay above 50 degrees.'
    ]
  },
  {
    url: 'https://hikes.example.com/',
    title: 'Alder Lake Hikes',
    hue: 145,
    text: [
      'Four walks from the same trailhead, shortest first.',
      'Lakeshore Loop: 2 Miles',
      'Flat all the way around, with a sandy beach at the far end.',
      'Fern Ridge: 5 Miles',
      'A steady climb through old cedars to the best view of the lake.'
    ],
    link: mapPage
  },
  {
    url: 'https://weather.example.com/',
    title: 'Weekend Rain',
    hue: 300,
    text: [
      'Cool and clear through Thursday, then a wet weekend.',
      'Today: 58 and Sunny',
      'Light wind from the west. Sunset is at 7:42.',
      'Saturday: 51 and Rain',
      'Half an inch by evening, clearing overnight.'
    ]
  },
  {
    url: 'https://books.example.com/',
    title: 'Book Club Picks',
    hue: 5,
    text: [
      'Three short novels, one long evening.',
      'The Lighthouse Ledger',
      'A keeper counts ships that nobody else can see.',
      'Salt and Thread',
      'Two sisters mend sails, and then a feud.'
    ]
  },
  {
    url: 'https://chess.example.com/',
    title: 'Daily Puzzle',
    hue: 32,
    text: [
      'White to move and win in three.',
      'Hint',
      'The rook looks trapped, but it only has to wait.',
      'Yesterday’s Answer',
      'Knight to f7, and the king runs out of squares.'
    ]
  }
]

/** a shopping spree to clean up, a site at a time, by path and title. */
const shops: readonly {
  site: string
  hue: number
  items: {readonly [path: string]: string}
}[] = [
  {
    site: 'lamps',
    hue: 48,
    items: {
      arc: 'Arc Lamp',
      brass: 'Brass Lamp',
      clip: 'Clip-On Lamp',
      globe: 'Globe Lamp',
      paper: 'Paper Lantern',
      piano: 'Piano Lamp'
    }
  },
  {
    site: 'rugs',
    hue: 12,
    items: {
      jute: 'Round Jute Rug',
      kitchen: 'Kitchen Mat',
      pads: 'About Rug Pads',
      runner: 'Hall Runner',
      shag: 'Shag Rug',
      wool: 'Wool Rug'
    }
  }
]
/**
 * the shops' tabs, over the ten that make Linear Tabs ask before it closes
 * them.
 */
const shopPages: readonly DemoPage[] = shops.flatMap(({site, hue, items}) =>
  Object.entries(items).map(([path, title]) => ({
    url: `https://${site}.example.com/${path}`,
    title,
    hue,
    text: [
      'Free returns for sixty days.',
      'In Stock',
      'Ships in two days, or pick it up this afternoon.',
      'Reviews',
      '“Looks just like the picture, and the cat approves.”'
    ]
  }))
)

/** links to paste in as a group. */
export const tripPages: readonly DemoPage[] = [
  {
    url: 'https://flights.example.com/',
    title: 'To Lisbon',
    hue: 205,
    text: [
      'Three nonstops a day in May.',
      'Morning: 7:15',
      'Lands in time for a late lunch.',
      'Overnight: 9:40',
      'Sleep on the way, and wake up by the river.'
    ]
  },
  {
    url: 'https://hotels.example.com/',
    title: 'River Hotels',
    hue: 345,
    text: [
      'Small places within a short walk of the water.',
      'The Blue Door',
      'Nine rooms, a roof terrace, and breakfast until noon.',
      'Casa Limoeiro',
      'A courtyard with a lemon tree, and bikes to borrow.'
    ]
  },
  {
    url: 'https://museums.example.com/',
    title: 'Open Late',
    hue: 260,
    text: [
      'Thursday nights, until ten.',
      'The Tile Museum',
      'Five hundred years of blue and white, in an old convent.',
      'The Tram Shed',
      'Every streetcar the city ever ran, and you can ring the bells.'
    ]
  }
]

/** the tab on screen, one that stays open. */
export const activeURL: string = 'https://hikes.example.com/'

/** the tabs the video starts with. */
export const startPages: readonly DemoPage[] = [...kept, ...shopPages]

/** the tabs left after the cleanup, the opened one beside its opener. */
export const keptURLs: readonly string[] = kept.flatMap(page =>
  page.link ? [page.url, page.link.url] : [page.url]
)

export const groupName: string = 'Trip'
/** the links to paste under the group's name, as lines of a .tabs file. */
export const linksText: string = tripPages
  .map(page => `  ${page.url}\n`)
  .join('')

const pages: readonly DemoPage[] = [...startPages, mapPage, ...tripPages]

export function findTitle(url: string): string | undefined {
  return pages.find(page => page.url === url)?.title
}

/** a page's HTML after its title, found by the title, since each is unique. */
export function pageHTML(title: string): string {
  const page = pages.find(page => page.title === title)
  if (!page) throw Error(`no page titled ${title}`)
  const site = new URL(page.url).hostname.split('.')[0]!
  const color = (light: number): string => `hsl(${page.hue} 62% ${light}%)`
  const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${color(42)}"/><text x="16" y="24.5" text-anchor="middle" font-family="DejaVu Sans" font-weight="700" font-size="24" fill="white">${site[0]!.toUpperCase()}</text></svg>`
  const [lede, ...sections] = page.text.map(text => Bun.escapeHTML(text))
  const blocks: string[] = []
  for (let i = 0; i < sections.length; i += 2)
    blocks.push(
      `<section><h2>${sections[i]}</h2><p>${sections[i + 1]}</p></section>`
    )
  const link = page.link
    ? `<a href="${page.link.url}" target="_blank">Open the ${page.link.title}</a>`
    : ''
  return `<meta charset="utf-8"><link rel="icon" href="data:image/svg+xml;base64,${btoa(icon)}">
    <style>
      body { margin: 0; background: white; color: #1f2328; font: 19px/1.4 'DejaVu Sans', sans-serif }
      header { display: flex; align-items: center; gap: 12px; padding: 10px 32px; font-weight: 600; text-transform: capitalize }
      header svg { width: 28px }
      .art { display: block; width: 100%; height: 120px }
      main { padding: 18px 32px }
      h1 { margin: 0; font-size: 40px; line-height: 1.2 }
      main > p { margin: 6px 0 16px; font-size: 21px; color: #59636e }
      a { display: inline-block; margin: 0 0 20px; padding: 10px 22px; border-radius: 10px; background: ${color(34)}; color: white; font-weight: 700; font-size: 21px; text-decoration: none }
      div { display: grid; grid-template-columns: 1fr 1fr; gap: 16px }
      section { padding: 14px 18px; border-radius: 12px; background: ${color(96)} }
      h2 { margin: 0 0 4px; font-size: 21px }
      section p { margin: 0 }
      /* a narrow window, as in the screenshots. */
      @media (max-width: 640px) {
        header { padding: 8px 24px }
        main { padding: 14px 24px }
        h1 { font-size: 34px }
        main > p { font-size: 18px; margin: 4px 0 14px }
        a { margin: 0 0 14px }
        section { padding: 12px 14px; font-size: 17px }
        h2 { font-size: 18px }
      }
    </style>
    <header>${icon}${site}</header>
    <svg class="art" viewBox="0 0 1080 210" preserveAspectRatio="none" aria-hidden="true">
      <rect width="1080" height="210" fill="${color(88)}"/>
      <circle cx="830" cy="72" r="38" fill="${color(97)}"/>
      <path d="M0 150 L190 60 L330 130 L520 30 L720 140 L900 80 L1080 150 V210 H0Z" fill="${color(72)}"/>
      <path d="M0 180 Q200 110 420 165 T820 150 T1080 175 V210 H0Z" fill="${color(52)}"/>
      <path d="M0 200 Q300 160 600 192 T1080 188 V210 H0Z" fill="${color(34)}"/>
    </svg>
    <main><h1>${Bun.escapeHTML(page.title)}</h1><p>${lede}</p>${link}<div>${blocks.join('')}</div></main>`
}
