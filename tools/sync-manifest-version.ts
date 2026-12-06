import { writeFileSync } from 'node:fs'
import npmPackage from '../package.json' with { type: 'json' }
import manifest from '../src/manifest.json' with { type: 'json' }

const { version } = npmPackage
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(version)) {
  throw new Error(`Expected a stable major.minor.patch version, got ${version}`)
}
if (version === '0.0.0' || version.split('.').some((part) => Number(part) > 65535)) {
  throw new Error(`Version ${version} is outside the Chrome manifest version range`)
}

if (manifest.version !== version) {
  const manifestUrl = new URL('../src/manifest.json', import.meta.url)
  writeFileSync(manifestUrl, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`)
}
