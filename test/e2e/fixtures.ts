import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { type BrowserContext, test as base, chromium, expect, type Worker } from '@playwright/test'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const builtExtensionRoot = path.join(projectRoot, 'dist/chrome')
const TEST_HOST_PERMISSIONS = ['http://127.0.0.1/*', 'https://127.0.0.1/*']

interface ExtensionFixtures {
  productionManifest: boolean
  context: BrowserContext
  serviceWorker: Worker
  extensionId: string
  popupPath: string
}

async function createTestExtension(): Promise<string> {
  const extensionRoot = await mkdtemp(path.join(os.tmpdir(), 'allow-copy-extension-'))
  await cp(builtExtensionRoot, extensionRoot, { recursive: true })

  const manifestPath = path.join(extensionRoot, 'manifest.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
    host_permissions?: string[]
  }
  manifest.host_permissions = TEST_HOST_PERMISSIONS
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

  return extensionRoot
}

export const test = base.extend<ExtensionFixtures>({
  productionManifest: [false, { option: true }],

  context: async ({ productionManifest }, use) => {
    const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'allow-copy-playwright-'))
    const extensionRoot = productionManifest ? builtExtensionRoot : await createTestExtension()
    let context: BrowserContext | undefined
    try {
      context = await chromium.launchPersistentContext(userDataDir, {
        channel: 'chromium',
        headless: true,
        ignoreDefaultArgs: ['--disable-back-forward-cache'],
        args: [
          `--disable-extensions-except=${extensionRoot}`,
          `--load-extension=${extensionRoot}`,
          ...(productionManifest ? ['--enable-unsafe-extension-debugging'] : []),
        ],
      })
      await use(context)
    } finally {
      await context?.close()
      if (!productionManifest) await rm(extensionRoot, { recursive: true, force: true })
      await rm(userDataDir, { recursive: true, force: true })
    }
  },

  serviceWorker: async ({ context }, use) => {
    const serviceWorker =
      context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
    await use(serviceWorker)
  },

  extensionId: async ({ serviceWorker }, use) => {
    const extensionId = new URL(serviceWorker.url()).hostname
    await use(extensionId)
  },

  popupPath: async ({ browserName: _browserName }, use) => {
    const manifest = JSON.parse(
      await readFile(path.join(builtExtensionRoot, 'manifest.json'), 'utf8'),
    ) as { action?: { default_popup?: string } }
    await use(manifest.action?.default_popup ?? 'action/index.html')
  },
})

export { expect }
