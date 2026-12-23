import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  const { cleanOcrText, directionByShape } = await server.ssrLoadModule('/src/utils/imageOcr.ts');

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

  // A ZIP of pictures opens as a comic; a ZIP that is an EPUB stays as it is.
  const { importFileAsEpub, importPicturesAsEpub } = await server.ssrLoadModule('/src/utils/importFile.ts');
  const { titleOfPictures } = await server.ssrLoadModule('/src/utils/cbzToEpub.ts');
  const labels = { textAuthor: 'T', htmlAuthor: 'H', comicAuthor: 'C' };
  const zipped = new File([await comic.generateAsync({ type: 'arraybuffer' })], 'tomo.zip', { type: 'application/zip' });
  const fromZip = await importFileAsEpub(zipped, labels);
  assert.equal(fromZip.name, 'テスト 3.epub');
  const epubZip = new JSZip();
  epubZip.file('mimetype', 'application/epub+zip');
  epubZip.file('META-INF/container.xml', '<container/>');
  const epubAsZip = new File([await epubZip.generateAsync({ type: 'arraybuffer' })], 'libro.zip', { type: 'application/zip' });
  assert.equal(await importFileAsEpub(epubAsZip, labels), epubAsZip, 'an EPUB named .zip opens as an EPUB');

  // Loose pictures: in the order of their names, other files left out, the book named after them.
  const picture = (name, byte, type = 'image/jpeg') => new File([new Uint8Array([byte])], name, { type });
  const loose = await importPicturesAsEpub(
    [picture('Kanojo_v02_p10.jpg', 3), picture('Kanojo_v02_p2.jpg', 2), new File(['x'], 'notas.txt', { type: 'text/plain' }), picture('Kanojo_v02_p1.png', 1, 'image/png')],
    { fallbackTitle: 'Cómic', author: 'C' },
  );
  assert.equal(loose.name, 'Kanojo_v02.epub');
  const looseBook = await JSZip.loadAsync(await loose.arrayBuffer());
  const loosePages = await Promise.all([0, 1, 2].map(async (index) => {
    const image = (await looseBook.file(`OEBPS/p${index}.xhtml`).async('string')).match(/src="([^"]+)"/)[1];
    return (await looseBook.file(`OEBPS/${image}`).async('uint8array'))[0];
  }));
  assert.deepEqual(loosePages, [1, 2, 3]);
  assert.equal(await importPicturesAsEpub([new File(['x'], 'a.txt', { type: 'text/plain' })], { fallbackTitle: 'x', author: 'y' }), null);
  // A gallery picture without an extension is named by its type.
  const gallery = await importPicturesAsEpub([picture('IMG_0001', 7, 'image/webp')], { fallbackTitle: 'Cómic', author: 'C' });
  assert.ok((await JSZip.loadAsync(await gallery.arrayBuffer())).file('OEBPS/images/p0.webp'));

  assert.equal(titleOfPictures(['Mi cómic/001.jpg', 'Mi cómic/002.jpg'], 'x'), 'Mi cómic', "a folder's name");
  assert.equal(titleOfPictures(['Naruto v01 - p001.jpg', 'Naruto v01 - p002.jpg'], 'x'), 'Naruto v01');
  assert.equal(titleOfPictures(['001.jpg', '002.jpg'], 'Cómic'), 'Cómic', 'only numbers: the fallback');

  // A RAR archive (CBR): written here as RAR 4 with stored (uncompressed) files, which unrar reads.
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (bytes) => {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
  const block = (fields) => {
    // fields: the header from HEAD_TYPE on; the CRC of those bytes goes first.
    const body = Buffer.from(fields);
    const head = Buffer.alloc(2);
    head.writeUInt16LE(crc32(body) & 0xffff);
    return Buffer.concat([head, body]);
  };
  const rarFile = (name, content) => {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.from(content);
    const header = Buffer.alloc(30 + nameBytes.length);
    header.writeUInt8(0x74, 0);
    header.writeUInt16LE(0x8000, 1);
    header.writeUInt16LE(32 + nameBytes.length, 3);
    header.writeUInt32LE(data.length, 5);
    header.writeUInt32LE(data.length, 9);
    header.writeUInt8(2, 13);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(0x5a210000, 18);
    header.writeUInt8(20, 22);
    header.writeUInt8(0x30, 23);
    header.writeUInt16LE(nameBytes.length, 24);
    header.writeUInt32LE(0x20, 26);
    nameBytes.copy(header, 30);
    return Buffer.concat([block(header), data]);
  };
  const main = Buffer.alloc(11);
  main.writeUInt8(0x73, 0);
  main.writeUInt16LE(0, 1);
  main.writeUInt16LE(13, 3);
  const end = Buffer.alloc(5);
  end.writeUInt8(0x7b, 0);
  end.writeUInt16LE(0x4000, 1);
  end.writeUInt16LE(7, 3);
  const rar = Buffer.concat([
    Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]),
    block(main),
    rarFile('Tomo\p10.jpg', [3]),
    rarFile('Tomo\p2.png', [2]),
    rarFile('Tomo\p1.png', [1]),
    rarFile('Tomo\leeme.txt', 'x'),
    rarFile('ComicInfo.xml', '<ComicInfo><Title>Tomo de prueba</Title><Writer>Autora</Writer></ComicInfo>'),
    block(end),
  ]);
  const { rarToEpub } = await server.ssrLoadModule('/src/utils/rarToEpub.ts');
  const wasm = readFileSync(resolve(root, 'node_modules/node-unrar-js/esm/js/unrar.wasm'));
  const fromRar = await rarToEpub(rar.buffer.slice(rar.byteOffset, rar.byteOffset + rar.length), { fallbackTitle: 'x', author: 'CBR' }, wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.length));
  assert.equal(fromRar.title, 'Tomo de prueba');
  const rarBook = await JSZip.loadAsync(await fromRar.blob.arrayBuffer());
  assert.match(await rarBook.file('OEBPS/content.opf').async('string'), /<dc:creator>Autora<\/dc:creator>/);
  const rarPages = await Promise.all([0, 1, 2].map(async (index) => {
    const image = (await rarBook.file(`OEBPS/p${index}.xhtml`).async('string')).match(/src="([^"]+)"/)[1];
    return (await rarBook.file(`OEBPS/${image}`).async('uint8array'))[0];
  }));
  assert.deepEqual(rarPages, [1, 2, 3], 'RAR pages in the order of their numbers');
  assert.equal(rarBook.file('OEBPS/p3.xhtml'), null, 'only pictures are pages');

  // Which way text runs, from its shape: one column, one line, or several lines (undecided: read both ways).
  const run = (from, to) => ({ from, to });
  assert.equal(directionByShape([run(10, 50)], [run(0, 300)]), true, 'one column');
  assert.equal(directionByShape([run(0, 400)], [run(10, 50)]), false, 'one line');
  assert.equal(directionByShape([run(0, 40), run(60, 100), run(120, 160)], [run(0, 200)]), null, 'several lines');
  assert.equal(directionByShape([], []), null);

  // What Tesseract returns, as Japanese is written.
  assert.equal(cleanOcrText('あ れ …財 布 を\n忘 れ ち ゃ っ た !'), 'あれ…財布を忘れちゃった！');
  assert.equal(cleanOcrText('、駅 前 の 店 街 。 |'), '駅前の店街。');
  assert.equal(cleanOcrText('おはよう ?\n\n今日は'), 'おはよう？\n今日は');
  assert.equal(cleanOcrText('BANG ! BOOM'), 'BANG ! BOOM', 'not Japanese: spaces stay');

  console.log('PASS: comic book archives (CBZ, CBR), ZIPs and loose pictures open as picture books, and OCR text reads as Japanese is written.');
} finally {
  await server.close();
}
