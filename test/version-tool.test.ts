import { describe, expect, it } from 'vitest'
import npmPackage from '../package.json'
import lockfile from '../package-lock.json'
import manifest from '../src/manifest.json'

describe('release metadata', () => {
  it('keeps the npm package private', () => {
    expect(npmPackage.private).toBe(true)
  })

  it('uses the same stable version in the package, lockfile, and Chrome manifest', () => {
    expect(npmPackage.version).toMatch(/^\d+\.\d+\.\d+$/u)
    expect(manifest.version).toBe(npmPackage.version)
    expect(lockfile.version).toBe(npmPackage.version)
    expect(lockfile.packages[''].version).toBe(npmPackage.version)
  })
})
