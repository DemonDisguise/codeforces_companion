import { describe, expect, it } from 'vitest'
import { parseProblemFilename, parseRatingFolder } from '../src/core'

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

describe('parseRatingFolder', () => {
  it.each([
    ['r_800', 800],
    ['r_900', 900],
    ['r_1000', 1000],
    ['r_1400', 1400],
    ['r_3500', 3500],
    ['r_3600', null],
    ['r_799', null],
    ['r_700', null],
    ['r_4000', null],
    ['r_850', null],
    ['r_1280', null],
    ['r_0900', null],
    ['r_0800', null],
    ['R_900', null],
    ['R_800', null],
    ['R_1200', null],
    ['r_900x', null],
    ['r_900 ', null],
    [' r_900', null],
    ['r_99', null],
    ['r_10000', null],
    ['edu', null],
    ['reports', null],
    ['800', null],
    ['rating-1600', null]
  ])('parseRatingFolder(%j) === %j', (input, expected) => {
    expect(parseRatingFolder(input)).toBe(expected)
  })
})
