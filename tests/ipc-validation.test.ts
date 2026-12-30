import { describe, expect, it } from 'vitest'
import {
  isAllowedExternalUrl,
  validatePingRequest,
  validateWorkspacePathRequest
} from '../src/shared/ipc'

describe('IPC validation helpers', () => {
  it('accepts valid ping payloads and trims whitespace', () => {
    expect(validatePingRequest({ message: '  hello  ' })).toEqual({ message: 'hello' })
  })

  it('rejects non-object, empty, and oversized ping payloads', () => {
    expect(() => validatePingRequest(null)).toThrow()
    expect(() => validatePingRequest('hello')).toThrow()
    expect(() => validatePingRequest([])).toThrow()
    expect(() => validatePingRequest({ message: 123 })).toThrow()
    expect(() => validatePingRequest({ message: '   ' })).toThrow()
    expect(() => validatePingRequest({ message: 'a'.repeat(201) })).toThrow()
  })

  it('allows only https://codeforces.com external URLs', () => {
    expect(isAllowedExternalUrl('https://codeforces.com/problemset/problem/1367/B')).toBe(true)
    expect(isAllowedExternalUrl('https://polygon.codeforces.com/')).toBe(true)
    expect(isAllowedExternalUrl('http://codeforces.com/')).toBe(false)
    expect(isAllowedExternalUrl('https://evilcodeforces.com/')).toBe(false)
    expect(isAllowedExternalUrl('https://example.com/')).toBe(false)
    expect(isAllowedExternalUrl('file:///C:/Windows/System32')).toBe(false)
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isAllowedExternalUrl('not-a-url')).toBe(false)
  })

  it('accepts valid workspace path payloads and trims whitespace', () => {
    expect(validateWorkspacePathRequest({ path: '  C:\\DSA\\cf  ' })).toEqual({
      path: 'C:\\DSA\\cf'
    })
  })

  it('rejects invalid, empty, null-byte, and oversized workspace path payloads', () => {
    expect(() => validateWorkspacePathRequest(null)).toThrow()
    expect(() => validateWorkspacePathRequest('C:\\DSA')).toThrow()
    expect(() => validateWorkspacePathRequest([])).toThrow()
    expect(() => validateWorkspacePathRequest({ path: 42 })).toThrow()
    expect(() => validateWorkspacePathRequest({ path: '   ' })).toThrow()
    expect(() => validateWorkspacePathRequest({ path: 'C:\\DSA\0bad' })).toThrow()
    expect(() => validateWorkspacePathRequest({ path: 'a'.repeat(4097) })).toThrow()
  })
})
