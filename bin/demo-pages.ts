// the demo video's made-up tabs: example.com pages served by the script, so
// nothing reaches the network.

export type DemoPage = {
  url: string
  title: string
  /** the site's color, in degrees: its icon and the art on its page. */
  hue: number
  /** the page's text: an opening line, then a heading and text by turns. */
  text: readonly string[]
}

/**
 * tabs to keep, out of order. sorted by URL, their icons run A to Z and
 * through the rainbow, so a viewer sees the sort without reading.
 */
const kept: readonly DemoPage[] = [
  {
    url: 'https://news.example.com/',
    title: 'News: Ferry Returns Friday',
    hue: 195,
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
    url: 'https://weather.example.com/',
    title: 'Weather This Week',
    hue: 320,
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
    title: 'Book Club: April Picks',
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
    url: 'https://recipes.example.com/',
    title: 'Recipes: Tomato Soup',
    hue: 235,
    text: [
      'Forty minutes, one pot, and no cream.',
      'Roast',
      'Halve two pounds of tomatoes and roast them with garlic until soft.',
      'Simmer',
      'Add stock and basil, cook for ten minutes, and blend.'
    ]
  },
  {
    url: 'https://hikes.example.com/',
    title: 'Hikes Near Alder Lake',
    hue: 145,
    text: [
      'Four walks from the same trailhead, shortest first.',
      'Lakeshore Loop: 2 Miles',
      'Flat all the way around, with a sandy beach at the far end.',
      'Fern Ridge: 5 Miles',
      'A steady climb through old cedars to the best view of the lake.'
    ]
  },
  {
    url: 'https://typing.example.com/',
    title: 'Typing Practice',
    hue: 275,
    text: [
      'Ten minutes a day, one row at a time.',
      'Lesson 4: The Top Row',
      'Keep your wrists level and reach with your fingers.',
      'Your Best So Far',
      '62 words a minute, last Tuesday.'
    ]
  },
  {
    url: 'https://chess.example.com/',
    title: 'Chess Puzzle of the Day',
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
      arc: 'Arc Floor Lamp',
      banker: 'Banker’s Desk Lamp',
      clip: 'Clip-On Reading Lamp',
      globe: 'Globe Table Lamp',
      gooseneck: 'Gooseneck Desk Lamp',
      lantern: 'Paper Lantern',
      mushroom: 'Mushroom Night Light',
      piano: 'Piano Lamp',
      tripod: 'Tripod Floor Lamp',
      used: 'Used Lamps Near You'
    }
  },
  {
    site: 'rugs',
    hue: 12,
    items: {
      braided: 'Braided Oval Rug',
      checkered: 'Checkered Wool Rug',
      cotton: 'Washable Cotton Rug',
      hallway: 'Hallway Runner',
      jute: 'Round Jute Rug',
      kitchen: 'Kitchen Mat',
      pads: 'Do You Need a Rug Pad?',
      shag: 'Shag Rug, Moss Green',
      sizes: 'Rug Size Guide',
      striped: 'Striped Flatweave Rug'
    }
  },
  {
    site: 'chairs',
    hue: 175,
    items: {
      bentwood: 'Bentwood Café Chair',
      canvas: 'Canvas Sling Chair',
      desk: 'Desk Chair With Arms',
      folding: 'Folding Chairs, Set of 4',
      reading: 'Deep Reading Chair',
      rocker: 'Porch Rocker',
      slipper: 'Slipper Chair',
      stool: 'Kitchen Stool',
      swivel: 'Swivel Armchair',
      wingback: 'Wingback Chair'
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
    title: 'Flights to Lisbon',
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
    title: 'Hotels by the River',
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
    title: 'Museums Open Late',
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

export const keptURLs: readonly string[] = kept.map(page => page.url)

/** the group to paste, as lines of a .tabs file. */
export const tripText: string = [
  'Trip',
  ...tripPages.map(page => `  ${page.url}`),
  ''
].join('\n')

const pages: readonly DemoPage[] = [...startPages, ...tripPages]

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
  return `<meta charset="utf-8"><link rel="icon" href="data:image/svg+xml;base64,${btoa(icon)}">
    <style>
      body { margin: 0; background: white; color: #1f2328; font: 18px/1.5 'DejaVu Sans', sans-serif }
      header { display: flex; align-items: center; gap: 12px; padding: 14px 48px; font-weight: 600; text-transform: capitalize }
      header svg { width: 28px }
      .art { display: block; width: 100%; height: 210px }
      main { padding: 24px 48px }
      h1 { margin: 0; font-size: 40px; line-height: 1.2 }
      main > p { margin: 8px 0 24px; font-size: 21px; color: #59636e }
      div { display: grid; grid-template-columns: 1fr 1fr; gap: 24px }
      section { padding: 18px 22px; border-radius: 12px; background: ${color(96)} }
      h2 { margin: 0 0 4px; font-size: 21px }
      section p { margin: 0 }
    </style>
    <header>${icon}${site}</header>
    <svg class="art" viewBox="0 0 1080 210" preserveAspectRatio="none" aria-hidden="true">
      <rect width="1080" height="210" fill="${color(88)}"/>
      <circle cx="830" cy="72" r="38" fill="${color(97)}"/>
      <path d="M0 150 L190 60 L330 130 L520 30 L720 140 L900 80 L1080 150 V210 H0Z" fill="${color(72)}"/>
      <path d="M0 180 Q200 110 420 165 T820 150 T1080 175 V210 H0Z" fill="${color(52)}"/>
      <path d="M0 200 Q300 160 600 192 T1080 188 V210 H0Z" fill="${color(34)}"/>
    </svg>
    <main><h1>${Bun.escapeHTML(page.title)}</h1><p>${lede}</p><div>${blocks.join('')}</div></main>`
}
