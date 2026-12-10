// Checks on src/index.css itself: colour contrast worked out from the theme
// tokens, and the rules that keep rows inside the viewport and keep the
// current/pressed state visible in forced-colors mode. There is no DOM here, so
// the sheet is read as text and parsed just far enough for these checks.

import { describe, expect, it } from 'vitest'

// Read from disk: Vitest blanks CSS imports, ?raw ones included, unless CSS
// processing is turned on for the whole run. The module name is a variable so
// the app's type config, which has no Node types, does not need them.
const fsModule = 'node:fs'
const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
  readFileSync(path: URL, encoding: 'utf8'): string
}
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')

interface Rule {
  /** The enclosing @media prelude, or null at the top level. */
  readonly media: string | null
  readonly selectors: readonly string[]
  readonly decls: ReadonlyMap<string, string>
  /** Offset in the sheet, so source order can be compared. */
  readonly at: number
}

function parseDecls(body: string): Map<string, string> {
  const decls = new Map<string, string>()
  for (const part of body.split(';')) {
    const colon = part.indexOf(':')
    if (colon > 0) decls.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim())
  }
  return decls
}

function parse(text: string, offset: number, media: string | null, out: Rule[]): Rule[] {
  let pos = 0
  while (pos < text.length) {
    const open = text.indexOf('{', pos)
    if (open < 0) break
    const prelude = text.slice(pos, open).trim().replace(/\s+/g, ' ')
    let depth = 1
    let end = open + 1
    while (depth > 0 && end < text.length) {
      if (text[end] === '{') depth += 1
      else if (text[end] === '}') depth -= 1
      end += 1
    }
    const body = text.slice(open + 1, end - 1)
    if (prelude.startsWith('@media')) parse(body, offset + open + 1, prelude, out)
    else out.push({ media, selectors: prelude.split(',').map((s) => s.trim()), decls: parseDecls(body), at: offset + pos })
    pos = end
  }
  return out
}

// Comments are blanked rather than removed, so offsets still match the sheet.
const rules = parse(css.replace(/\/\*[\s\S]*?\*\//g, (c) => ' '.repeat(c.length)), 0, null, [])

/** The value that wins for `selector` in one media context: the last rule that sets it. */
function value(selector: string, prop: string, media: string | null = null): string | undefined {
  let found: string | undefined
  for (const rule of rules) {
    if (rule.media === media && rule.selectors.includes(selector) && rule.decls.has(prop)) found = rule.decls.get(prop)
  }
  return found
}

const tokens = new Map([...(rules.find((r) => r.selectors.includes(':root'))?.decls ?? [])])
function resolve(v: string | undefined): string {
  const m = v?.match(/^var\((--[\w-]+)\)$/)
  return m ? resolve(tokens.get(m[1])) : (v ?? '')
}

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  const channel = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** `fg` drawn at `alpha` opacity over `bg`. Browsers blend opacity in sRGB, channel by channel. */
function over(fg: string, bg: string, alpha: number): string {
  const [f, b] = [parseInt(fg.slice(1), 16), parseInt(bg.slice(1), 16)]
  const mixed = [16, 8, 0].map((shift) => Math.round(alpha * ((f >> shift) & 255) + (1 - alpha) * ((b >> shift) & 255)))
  return `#${mixed.map((c) => c.toString(16).padStart(2, '0')).join('')}`
}

/** The rows of a grid-template-areas value, e.g. `'sym price' 'sym chg'` → ['sym price', 'sym chg']. */
function areas(selector: string, media: string | null = null): string[] {
  return [...(value(selector, 'grid-template-areas', media) ?? '').matchAll(/'([^']*)'/g)].map((m) => m[1].trim())
}

describe('index.css', () => {
  describe('change text contrast (WCAG AA, 4.5:1 for small text)', () => {
    const surfaces = ['--surface', '--surface-2', '--surface-3'] as const

    it.each(surfaces)('down text reads at 4.5:1 or more on %s', (surface) => {
      const text = resolve(value('.down', 'color'))
      expect(text).toMatch(/^#[0-9a-f]{6}$/i)
      expect(contrast(text, resolve(tokens.get(surface)))).toBeGreaterThanOrEqual(4.5)
    })

    it.each(surfaces)('up text reads at 4.5:1 or more on %s', (surface) => {
      const text = resolve(value('.up', 'color'))
      expect(contrast(text, resolve(tokens.get(surface)))).toBeGreaterThanOrEqual(4.5)
    })

    it('keeps the --down token for strokes and fills', () => {
      expect(tokens.get('--down')).toBe('#ef4444')
    })
  })

  describe('search dropdown text', () => {
    // "No matches" and a failed search ("Search is busy: …") are both bare text in
    // <li class="search__empty">, so this one class colours both.
    it("reads 'No matches' and a failed search at 4.5:1 or more on the dropdown", () => {
      const dropdown = resolve(value('.search__results', 'background'))
      expect(dropdown).toMatch(/^#[0-9a-f]{6}$/i)
      expect(contrast(resolve(value('.search__empty', 'color')), dropdown)).toBeGreaterThanOrEqual(4.5)
    })

    it('has no other rule that recolours that text', () => {
      const recolours = rules.filter((r) => r.selectors.some((s) => s.includes('search__empty')) && r.decls.has('color'))
      expect(recolours.flatMap((r) => r.selectors)).toEqual(['.search__empty'])
    })
  })

  describe('rows shrink to fit instead of widening the page', () => {
    it('lets the row, the sparkline and an empty sparkline shrink', () => {
      expect(value('.wl-row__main', 'min-width')).toBe('0')
      expect(value('.spark', 'min-width')).toBe('0')
      expect(value('.spark--empty', 'flex')).toBe('0 1 72px')
      expect(value('.spark--empty', 'min-width')).toBe('0')
    })

    it('stops the one-column layout growing to fit its widest row', () => {
      expect(value('.layout', 'grid-template-columns', '@media (max-width: 880px)')).toBe('minmax(0, 1fr)')
    })

    it('tightens the row at 360px and below', () => {
      const narrow = '@media (max-width: 360px)'
      // auto, not 0: below its text width the price would spill over the sparkline.
      expect(value('.wl-row__price', 'min-width', narrow)).toBe('auto')
      expect(parseFloat(value('.wl-row__main', 'gap', narrow) ?? 'NaN')).toBeLessThan(
        parseFloat(value('.wl-row__main', 'gap') ?? 'NaN'),
      )
    })

    it("stacks a mover's price over its change at 360px and below, so the ticker keeps its width", () => {
      const narrow = '@media (max-width: 360px)'
      const oneColumn = '@media (max-width: 880px)'
      for (const sel of ['.mover__main', '.movers__list--active .mover__main']) {
        // The two numeric columns' floors (76px and 72px) left a 320px row 22px for
        // the ticker, which cut "NVDA" to "N…". One auto column holds both numbers.
        const columns = value(sel, 'grid-template-columns', narrow)
        expect(columns).toBe('minmax(0, 1fr) auto')
        expect(columns).not.toMatch(/\d+px/)
        // Both blocks apply at 360px and below; the one-column rules already set it for Most active.
        expect(value(sel, 'row-gap', narrow) ?? value(sel, 'row-gap', oneColumn)).toBe('0')
        // Same specificity as the one-column rules, so only source order lets these win.
        const rule = (media: string) => rules.find((r) => r.media === media && r.selectors.includes(sel))
        expect(rule(narrow)!.at).toBeGreaterThan(rule(oneColumn)!.at)
      }
      expect(areas('.mover__main', narrow)).toEqual(['sym price', 'sym chg'])
      // Most active: the $ traded stays under the ticker.
      expect(areas('.movers__list--active .mover__main', narrow)).toEqual(['sym price', 'traded chg'])
    })

    it('keeps every touch target at 44px', () => {
      const coarse = '@media (pointer: coarse)'
      for (const sel of ['.wl-row__retry', '.wl-row__remove', '.mover__star']) {
        expect(value(sel, 'min-width', coarse)).toBe('44px')
        expect(value(sel, 'min-height', coarse)).toBe('44px')
      }
    })
  })

  describe('forced-colors mode', () => {
    const forced = '@media (forced-colors: active)'

    it('marks the pressed list button and the active chart range with system highlight colours', () => {
      for (const sel of [".range[aria-pressed='true']", '.range.is-active']) {
        expect(value(sel, 'forced-color-adjust', forced)).toBe('none')
        expect(value(sel, 'background', forced)).toBe('Highlight')
        expect(value(sel, 'color', forced)).toBe('HighlightText')
      }
    })

    it('forces the focus ring of the pressed and active buttons to a system colour', () => {
      // forced-color-adjust: none above also stops the mode forcing their outline,
      // which would stay the light accent: about 2:1 on a light high-contrast Canvas.
      for (const sel of [".range[aria-pressed='true']:focus-visible", '.range.is-active:focus-visible']) {
        expect(value(sel, 'outline-color', forced)).toBe('CanvasText')
      }
      // More specific than .range:focus-visible, which sets the accent ring.
      expect(value('.range:focus-visible', 'outline')).toBe('2px solid var(--accent)')
    })

    it('outlines the current mover, the current fund and the active watchlist row', () => {
      for (const sel of [".mover__main[aria-current='true']", ".fund[aria-current='true']", '.wl-row.is-active']) {
        expect(value(sel, 'outline', forced)).toBe('2px solid Highlight')
        expect(value(sel, 'outline-offset', forced)).toBe('-2px')
      }
    })

    it('comes before the focus rings, so a focused current row still shows its focus ring', () => {
      const block = rules.find((r) => r.media === forced)
      // Same specificity as the outline above, so only source order decides.
      const firstRing = rules.find((r) => r.selectors.includes('.mover__main:focus-visible'))
      expect(block).toBeDefined()
      expect(firstRing).toBeDefined()
      expect(block!.at).toBeLessThan(firstRing!.at)
    })
  })

  describe('main panel', () => {
    it('draws no ring on the panel itself: it is a focus target, not a control', () => {
      expect(value('.main-panel:focus', 'outline')).toBe('none')
    })

    describe('a stale stock, faded while the picked one loads', () => {
      const surface = resolve(tokens.get('--surface'))
      const text = value('body', 'color')
      // The text inside each faded part, as the rules that colour it. A faded part
      // missing here fails below until its text is listed, and so checked.
      const textIn: Readonly<Record<string, readonly (string | undefined)[]>> = {
        '.main-panel--stale .quote__name': [value('.quote__name', 'color')],
        // The price, the change (up, down, or "—" in the text colour) and the date.
        '.main-panel--stale .quote__price': [text, value('.up', 'color'), value('.down', 'color'), value('.quote__asof', 'color')],
        '.main-panel--stale .stat__value': [text],
        // The drawing only, which holds no text. Fading the whole .chart would also
        // fade its hover tooltip, whose price would drop to about 4.2:1.
        '.main-panel--stale .chart__svg': [],
        '.main-panel--stale .chart__crosshair': [],
        '.main-panel--stale .chart__dot': [],
      }
      const faded = rules
        .filter((r) => r.decls.has('opacity'))
        .flatMap((r) =>
          r.selectors
            .filter((s) => s.startsWith('.main-panel--stale '))
            .map((s) => ({ selector: s, media: r.media, opacity: parseFloat(r.decls.get('opacity')!) })),
        )

      it('fades the chart strongly', () => {
        expect(value('.main-panel--stale .chart__svg', 'opacity')).toBe('0.5')
      })

      it('keeps every faded text at 4.5:1 or more on the panel', () => {
        expect(faded.length).toBeGreaterThan(0)
        for (const { selector, media, opacity } of faded) {
          expect(media).toBeNull()
          expect(Object.keys(textIn)).toContain(selector)
          for (const colour of textIn[selector]) {
            const fg = resolve(colour)
            expect(fg).toMatch(/^#[0-9a-f]{6}$/i)
            expect(contrast(over(fg, surface, opacity), surface), `${selector}: ${colour}`).toBeGreaterThanOrEqual(4.5)
          }
        }
      })

      it('leaves the symbol row, the star and the stat labels as they are', () => {
        const selectors = faded.map((f) => f.selector)
        for (const part of ['.quote', '.quote__id', '.quote__symbol-row', '.quote__symbol', '.star', '.stats', '.stat', '.stat__label']) {
          expect(selectors).not.toContain(`.main-panel--stale ${part}`)
        }
      })
    })
  })
})
