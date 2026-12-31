import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const TOKENS_PATH = resolve(__dirname, '../src/renderer/src/styles/tokens.css')

type ThemeTokens = Record<string, string>

interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

function parseBlock(css: string, selector: string): ThemeTokens {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css)
  if (!match) {
    throw new Error(`Could not find selector "${selector}" in tokens.css`)
  }
  const tokens: ThemeTokens = {}
  const propRe = /(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g
  let propMatch: RegExpExecArray | null
  while ((propMatch = propRe.exec(match[1])) !== null) {
    tokens[propMatch[1]] = propMatch[2].trim()
  }
  return tokens
}

function parseColor(value: string): Rgba {
  const hex = /^#([0-9a-fA-F]{6})$/.exec(value)
  if (hex) {
    const n = Number.parseInt(hex[1], 16)
    return {
      r: (n >> 16) & 255,
      g: (n >> 8) & 255,
      b: n & 255,
      a: 1
    }
  }
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(value)
  if (rgba) {
    return {
      r: Number(rgba[1]),
      g: Number(rgba[2]),
      b: Number(rgba[3]),
      a: rgba[4] !== undefined ? Number(rgba[4]) : 1
    }
  }
  throw new Error(`Unsupported color format in tokens.css: "${value}"`)
}

function composite(fg: Rgba, bg: Rgba): Rgba {
  const alpha = fg.a + bg.a * (1 - fg.a)
  if (alpha === 0) return { r: 0, g: 0, b: 0, a: 0 }
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / alpha,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / alpha,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / alpha,
    a: alpha
  }
}

function relativeLuminance(c: Rgba): number {
  const channel = (v: number): number => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b)
}

function contrastRatio(fgToken: string, bgToken: string, baseBgToken?: string): number {
  const rawBg = parseColor(bgToken)
  const bg = rawBg.a < 1 && baseBgToken ? composite(rawBg, parseColor(baseBgToken)) : rawBg
  const rawFg = parseColor(fgToken)
  const fg = rawFg.a < 1 ? composite(rawFg, bg) : rawFg
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

interface PairSpec {
  fg: string
  bg: string
  baseBg?: string
  min: number
  label: string
}

const PAIRS: PairSpec[] = [
  // Body & primary text (4.5:1)
  { fg: '--text', bg: '--bg', min: 4.5, label: 'primary text on page bg' },
  { fg: '--text', bg: '--surface', min: 4.5, label: 'primary text on surface' },
  { fg: '--text', bg: '--side', min: 4.5, label: 'primary text on sidebar' },
  { fg: '--text', bg: '--pill', min: 4.5, label: 'primary text on pill/chip' },
  { fg: '--text', bg: '--sel', baseBg: '--side', min: 4.5, label: 'active nav text on sidebar' },

  // Secondary text (4.5:1)
  { fg: '--text2', bg: '--bg', min: 4.5, label: 'secondary text on page bg' },
  { fg: '--text2', bg: '--surface', min: 4.5, label: 'secondary text on surface' },
  { fg: '--text2', bg: '--side', min: 4.5, label: 'secondary text on sidebar' },
  { fg: '--text2', bg: '--pill', min: 4.5, label: 'secondary text on pill/chip' },
  { fg: '--text2', bg: '--sel', baseBg: '--side', min: 4.5, label: 'secondary text on selected' },

  // Muted text (4.5:1 for small text)
  { fg: '--muted', bg: '--bg', min: 4.5, label: 'muted text on page bg' },
  { fg: '--muted', bg: '--surface', min: 4.5, label: 'muted text on surface' },
  { fg: '--muted', bg: '--side', min: 4.5, label: 'muted text on sidebar' },
  { fg: '--muted', bg: '--pill', min: 4.5, label: 'muted text on pill/chip' },

  // Primary button
  { fg: '--primary-fg', bg: '--primary-bg', min: 4.5, label: 'primary button fg on bg' },

  // Status / semantic text on surface, bg, pill (4.5:1)
  { fg: '--ok', bg: '--surface', min: 4.5, label: 'ok text on surface' },
  { fg: '--ok', bg: '--bg', min: 4.5, label: 'ok text on page bg' },
  { fg: '--ok', bg: '--pill', min: 4.5, label: 'ok chip text on pill' },

  { fg: '--warn', bg: '--surface', min: 4.5, label: 'warn text on surface' },
  { fg: '--warn', bg: '--bg', min: 4.5, label: 'warn text on page bg' },
  { fg: '--warn', bg: '--pill', min: 4.5, label: 'warn chip text on pill' },

  { fg: '--danger', bg: '--surface', min: 4.5, label: 'danger text on surface' },
  { fg: '--danger', bg: '--bg', min: 4.5, label: 'danger text on page bg' },
  { fg: '--danger', bg: '--pill', min: 4.5, label: 'danger chip text on pill' },

  // Accent as UI component / focus ring / chart stroke (3.0:1)
  { fg: '--accent', bg: '--bg', min: 3.0, label: 'accent focus ring / chart on page bg' },
  { fg: '--accent', bg: '--surface', min: 3.0, label: 'accent focus ring / chart on surface' },
  { fg: '--accent', bg: '--side', min: 3.0, label: 'accent focus ring on sidebar' },

  // Accent badge/text when used with --accent-fg
  { fg: '--accent-fg', bg: '--accent', min: 4.5, label: 'accent badge fg on accent bg' },

  // Chart series strokes/bars on surface (3.0:1)
  { fg: '--ok', bg: '--surface', min: 3.0, label: 'ok chart series on surface' },
  { fg: '--warn', bg: '--surface', min: 3.0, label: 'warn chart series on surface' },
  { fg: '--muted', bg: '--surface', min: 3.0, label: 'muted chart series on surface' }
]

describe('WCAG AA design token contrast', () => {
  const css = readFileSync(TOKENS_PATH, 'utf8')
  const light = parseBlock(css, ':root')
  const dark = parseBlock(css, ":root[data-theme='dark']")

  const themes: Array<[string, ThemeTokens]> = [
    ['light', light],
    ['dark', dark]
  ]

  for (const [themeName, tokens] of themes) {
    it(`meets contrast ratios in ${themeName} theme`, () => {
      const failures: string[] = []
      for (const pair of PAIRS) {
        const fgVal = tokens[pair.fg]
        const bgVal = tokens[pair.bg]
        if (!fgVal || !bgVal) {
          failures.push(`Missing token for ${pair.label}: ${pair.fg} or ${pair.bg}`)
          continue
        }
        const baseBgVal = pair.baseBg ? tokens[pair.baseBg] : undefined
        const ratio = contrastRatio(fgVal, bgVal, baseBgVal)
        if (ratio < pair.min) {
          failures.push(
            `${pair.label} (${pair.fg}=${fgVal} on ${pair.bg}=${bgVal}): ${ratio.toFixed(2)}:1 < ${pair.min}:1`
          )
        }
      }
      expect(failures, failures.join('\n')).toEqual([])
    })
  }
})
