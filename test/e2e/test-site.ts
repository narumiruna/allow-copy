export const TEST_PORT = Number(process.env.ALLOW_COPY_TEST_PORT ?? 4173)
export const TEST_ORIGIN = `http://127.0.0.1:${TEST_PORT}`
export const BLOCKED_INTERACTIONS_URL = `${TEST_ORIGIN}/test/fixtures/blocked-interactions.html`
