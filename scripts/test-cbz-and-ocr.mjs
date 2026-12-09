import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import JSZip from 'jszip';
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
  const { cbzToEpub } = await server.ssrLoadModule('/src/utils/cbzToEpub.ts');
  const { cleanOcrText } = await server.ssrLoadModule('/src/utils/imageOcr.ts');

  // A comic book archive: its pictures in the order of their numbers, junk left out, its details read.
  const comic = new JSZip();
  comic.file('Vol/page10.jpg', new Uint8Array([3]));
  comic.file('Vol/page2.png', new Uint8Array([2]));
  comic.file('Vol/page1.png', new Uint8Array([1]));
  comic.file('__MACOSX/Vol/._page1.png', 'junk');
  comic.file('Vol/notes.txt', 'not a page');
  comic.file('ComicInfo.xml', '<ComicInfo><Series>テスト</Series><Number>3</Number><Writer>作者</Writer><Manga>YesAndRightToLeft</Manga></ComicInfo>');
  const { blob, title } = await cbzToEpub(await comic.generateAsync({ type: 'arraybuffer' }), { fallbackTitle: 'file', author: 'CBZ' });
  assert.equal(title, 'テスト 3');
  const book = await JSZip.loadAsync(await blob.arrayBuffer());
  const opf = await book.file('OEBPS/content.opf').async('string');
  assert.match(opf, /<dc:creator>作者<\/dc:creator>/);
  assert.match(opf, /page-progression-direction="rtl"/);
  const pages = await Promise.all([0, 1, 2].map(async (index) => {
    const xhtml = await book.file(`OEBPS/p${index}.xhtml`).async('string');
    const image = xhtml.match(/src="([^"]+)"/)[1];
    return (await book.file(`OEBPS/${image}`).async('uint8array'))[0];
  }));
  assert.deepEqual(pages, [1, 2, 3], 'page2 before page10');
  assert.equal(book.file('OEBPS/p3.xhtml'), null, 'only pictures are pages');

  // Without details, the file's name; a comic that is not manga reads left to right.
  const western = new JSZip();
  western.file('a.jpg', new Uint8Array([1]));
  western.file('ComicInfo.xml', '<ComicInfo><Manga>No</Manga></ComicInfo>');
  const plain = await cbzToEpub(await western.generateAsync({ type: 'arraybuffer' }), { fallbackTitle: 'Mi cómic', author: 'CBZ' });
  assert.equal(plain.title, 'Mi cómic');
  assert.match(await (await JSZip.loadAsync(await plain.blob.arrayBuffer())).file('OEBPS/content.opf').async('string'), /page-progression-direction="ltr"/);
  await assert.rejects(cbzToEpub(await new JSZip().generateAsync({ type: 'arraybuffer' }), { fallbackTitle: 'x', author: 'y' }));

  // What Tesseract returns, as Japanese is written.
  assert.equal(cleanOcrText('あ れ …財 布 を\n忘 れ ち ゃ っ た !'), 'あれ…財布を忘れちゃった！');
  assert.equal(cleanOcrText('、駅 前 の 店 街 。 |'), '駅前の店街。');
  assert.equal(cleanOcrText('おはよう ?\n\n今日は'), 'おはよう？\n今日は');
  assert.equal(cleanOcrText('BANG ! BOOM'), 'BANG ! BOOM', 'not Japanese: spaces stay');

  console.log('PASS: comic book archives open as picture books, and OCR text reads as Japanese is written.');
} finally {
  await server.close();
}
