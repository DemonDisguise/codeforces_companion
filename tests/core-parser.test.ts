import { describe, expect, it } from 'vitest'
import { parseProblemFilename, parseRatingFolderName } from '../src/core'

describe('parseProblemFilename', () => {
  it('parses standard Codeforces filenames case-insensitively', () => {
    expect(parseProblemFilename('4a.py')).toEqual({
      kind: 'parsed',
      contestId: 4,
      problemIndex: 'A',
      canonicalKey: '4:A',
      confidence: 'high'
    })

    expect(parseProblemFilename('71A.py')).toEqual({
      kind: 'parsed',
      contestId: 71,
      problemIndex: 'A',
      canonicalKey: '71:A',
      confidence: 'high'
    })

    expect(parseProblemFilename('1900C1.py')).toEqual({
      kind: 'parsed',
      contestId: 1900,
      problemIndex: 'C1',
      canonicalKey: '1900:C1',
      confidence: 'high'
    })

    expect(parseProblemFilename('1722a.py')).toEqual({
      kind: 'parsed',
      contestId: 1722,
      problemIndex: 'A',
      canonicalKey: '1722:A',
      confidence: 'high'
    })

    expect(parseProblemFilename('1900c1.PY')).toEqual({
      kind: 'parsed',
      contestId: 1900,
      problemIndex: 'C1',
      canonicalKey: '1900:C1',
      confidence: 'high'
    })
  })

  it('parses filenames with separator and descriptive slug', () => {
    expect(parseProblemFilename('4A_Watermelon.py')).toEqual({
      kind: 'parsed',
      contestId: 4,
      problemIndex: 'A',
      canonicalKey: '4:A',
      confidence: 'medium'
    })

    expect(parseProblemFilename('1367B-even-array.py')).toEqual({
      kind: 'parsed',
      contestId: 1367,
      problemIndex: 'B',
      canonicalKey: '1367:B',
      confidence: 'medium'
    })
  })

  it('rejects junk and unparseable filenames with local keys', () => {
    expect(parseProblemFilename('p1.py', 'r_800/p1.py')).toEqual({
      kind: 'unrecognised',
      localKey: 'local:r_800/p1.py',
      confidence: 'none'
    })

    expect(parseProblemFilename('notes.txt', 'r_800/notes.txt')).toEqual({
      kind: 'unrecognised',
      localKey: 'local:r_800/notes.txt',
      confidence: 'none'
    })

    expect(parseProblemFilename('readme.md')).toEqual({
      kind: 'unrecognised',
      localKey: 'local:readme.md',
      confidence: 'none'
    })

    expect(parseProblemFilename('0A.py')).toEqual({
      kind: 'unrecognised',
      localKey: 'local:0A.py',
      confidence: 'none'
    })

    expect(parseProblemFilename('4abc.py')).toEqual({
      kind: 'unrecognised',
      localKey: 'local:4abc.py',
      confidence: 'none'
    })
  })
})

describe('parseRatingFolderName', () => {
  it('detects default r_<rating> folders case-insensitively', () => {
    expect(parseRatingFolderName('r_800')).toBe(800)
    expect(parseRatingFolderName('r_1400')).toBe(1400)
    expect(parseRatingFolderName('R_1200')).toBe(1200)
  })

  it('rejects non-rating folders and out-of-range digit counts', () => {
    expect(parseRatingFolderName('r_99')).toBeNull()
    expect(parseRatingFolderName('r_10000')).toBeNull()
    expect(parseRatingFolderName('edu')).toBeNull()
    expect(parseRatingFolderName('reports')).toBeNull()
    expect(parseRatingFolderName('800')).toBeNull()
  })

  it('supports a configurable regex pattern', () => {
    expect(parseRatingFolderName('rating-1600', '^rating-(\\d{3,4})$')).toBe(1600)
    expect(parseRatingFolderName('r_800', '^rating-(\\d{3,4})$')).toBeNull()
  })
})
