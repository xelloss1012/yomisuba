import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { createServer } from 'vite';

const root = resolve(import.meta.dirname, '..');
const server = await createServer({
  configFile: resolve(root, 'vite.config.ts'),
  root,
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
});

try {
  const { parseDictChromeResponse, parseGtxResponse, translateWithGoogle } = await server.ssrLoadModule('/src/utils/googleTranslate.ts');

  // The shapes each endpoint answers with.
  assert.equal(parseDictChromeResponse([['Hace buen tiempo hoy', 'ja']]), 'Hace buen tiempo hoy');
  assert.equal(parseDictChromeResponse(['Hola']), 'Hola');
  assert.equal(parseDictChromeResponse([]), null);
  assert.equal(parseDictChromeResponse({ error: 1 }), null);
  assert.equal(parseGtxResponse([[['Hace buen tiempo ', '今日は'], ['hoy.', 'いい天気']], null, 'ja']), 'Hace buen tiempo hoy.');
  assert.equal(parseGtxResponse(null), null);

  // When the first endpoint refuses (too many requests), the second one answers.
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url).includes('clients5') ? 'clients5' : 'gtx');
    if (String(url).includes('clients5')) return new Response('<html>Sorry...</html>', { status: 429 });
    return new Response(JSON.stringify([[['Hola', 'こんにちは']], null, 'ja']), { status: 200 });
  };
  assert.equal(await translateWithGoogle('こんにちは', 'es'), 'Hola');
  assert.deepEqual(calls, ['clients5', 'gtx']);

  // Both refusing: the error says why.
  globalThis.fetch = async () => new Response('<html>Sorry...</html>', { status: 429 });
  await assert.rejects(translateWithGoogle('こんにちは', 'es'), /HTTP 429, HTTP 429/);

  // A failure kept by an earlier version is not handed out as a translation.
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  };
  const { getCachedTranslation, saveCachedTranslation } = await server.ssrLoadModule('/src/utils/translationCache.ts');
  saveCachedTranslation('google', 'es', 'あいうえお', 'No se pudo traducir el texto.');
  assert.equal(getCachedTranslation('google', 'es', 'あいうえお'), null);
  saveCachedTranslation('google', 'es', 'かきくけこ', 'Kakikukeko');
  assert.equal(getCachedTranslation('google', 'es', 'かきくけこ'), 'Kakikukeko');

  console.log('PASS: Google translation falls back between endpoints, says why it fails, and failures are not cached.');
} finally {
  await server.close();
}
