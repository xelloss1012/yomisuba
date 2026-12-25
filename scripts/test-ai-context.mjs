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
  const { translateWithAi, explainWithAi, askAboutExplanationWithAi } = await server.ssrLoadModule('/src/utils/aiTranslation.ts');
  const sent = [];
  globalThis.fetch = async (url, options) => {
    const href = String(url);
    if (href.includes('/models?')) {
      return new Response(JSON.stringify({ models: [{ name: 'models/gemini-test-flash', supportedGenerationMethods: ['generateContent'] }] }), { status: 200 });
    }
    const body = JSON.parse(options.body);
    sent.push({ href, body });
    const answer = 'respuesta';
    return new Response(JSON.stringify(href.includes('generativelanguage')
      ? { candidates: [{ content: { parts: [{ text: answer }] } }] }
      : { choices: [{ message: { content: answer } }] }), { status: 200 });
  };
  const context = { title: 'この素晴らしい世界に祝福を！', creator: '暁なつめ', sentence: 'アクアが実に楽しそうにケラケラと笑う。' };

  // The translation is told the book and the sentence the word is in.
  await translateWithAi('openai', 'key', 'ケラケラ', undefined, 'es', context);
  const translation = sent.at(-1).body.messages.at(-1).content;
  assert.match(translation, /この素晴らしい世界に祝福を！/);
  assert.match(translation, /暁なつめ/);
  assert.match(translation, /アクアが実に楽しそうにケラケラと笑う。/);
  assert.match(translation, /no inventes/);
  // Without context, nothing about a book.
  await translateWithAi('openai', 'key', 'ケラケラ', undefined, 'es');
  assert.doesNotMatch(sent.at(-1).body.messages.at(-1).content, /Contexto/);
  // A whole sentence is not repeated as its own context.
  await translateWithAi('openai', 'key', context.sentence, undefined, 'en', context);
  assert.doesNotMatch(sent.at(-1).body.messages.at(-1).content, /sentence of the book/);

  // The explanation too, in each language's prompt.
  await explainWithAi('gemini', 'key', 'ケラケラ', undefined, 'ja', context);
  assert.match(sent.at(-1).body.contents.at(-1).parts[0].text, /『この素晴らしい世界に祝福を！』/);

  // A follow-up question carries the conversation: the text, the explanation, earlier questions, then the new one.
  await askAboutExplanationWithAi('gemini', 'key', 'ケラケラ', undefined, 'es', context, 'EXPLICACIÓN', [{ question: 'P1', answer: 'R1' }], '¿Y en otro contexto?');
  const turns = sent.at(-1).body.contents;
  assert.deepEqual(turns.map((turn) => turn.role), ['user', 'model', 'user', 'model', 'user']);
  assert.match(turns[0].parts[0].text, /ケラケラ/);
  assert.equal(turns[1].parts[0].text, 'EXPLICACIÓN');
  assert.equal(turns[2].parts[0].text, 'P1');
  assert.equal(turns[3].parts[0].text, 'R1');
  assert.equal(turns[4].parts[0].text, '¿Y en otro contexto?');
  // And the same with the chat-style providers.
  await askAboutExplanationWithAi('openai', 'key', 'ケラケラ', undefined, 'es', context, 'EXPLICACIÓN', [], '¿Por qué?');
  assert.deepEqual(sent.at(-1).body.messages.map((message) => message.role), ['system', 'user', 'assistant', 'user']);

  console.log('PASS: AI translations and explanations are told the book and the sentence, and follow-up questions keep the conversation.');
} finally {
  await server.close();
}
