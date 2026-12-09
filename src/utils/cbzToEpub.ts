import JSZip from 'jszip';

/**
 * A comic book archive (CBZ: a ZIP of page pictures) as an EPUB of picture pages, one page per picture,
 * so that the reader opens it as any other book.
 */

const IMAGE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
};

export interface CbzOptions {
  fallbackTitle: string;
  author: string;
}

const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A tag of the archive's ComicInfo.xml, when it has one. */
const comicInfoField = (xml: string, field: string): string => {
  const match = xml.match(new RegExp(`<${field}>([\\s\\S]*?)</${field}>`, 'i'));
  return match ? match[1].trim() : '';
};

export async function cbzToEpub(data: ArrayBuffer, options: CbzOptions): Promise<{ blob: Blob; title: string }> {
  const archive = await JSZip.loadAsync(data);
  // The pages in the order of their names, numbers read as numbers (2 before 10).
  const pages = Object.values(archive.files)
    .filter((entry) => !entry.dir && !/(^|\/)(__MACOSX|\.)/.test(entry.name))
    .filter((entry) => IMAGE_TYPES[entry.name.split('.').pop()?.toLowerCase() || ''])
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  if (!pages.length) throw new Error('The archive has no pictures.');

  const infoEntry = Object.values(archive.files).find((entry) => /(^|\/)comicinfo\.xml$/i.test(entry.name));
  const info = infoEntry ? await infoEntry.async('string') : '';
  const series = comicInfoField(info, 'Series');
  const number = comicInfoField(info, 'Number');
  const title = comicInfoField(info, 'Title')
    || (series ? `${series}${number ? ` ${number}` : ''}` : '')
    || options.fallbackTitle;
  const author = comicInfoField(info, 'Writer') || comicInfoField(info, 'Penciller') || options.author;
  // Manga reads from right to left unless the archive says otherwise.
  const leftToRight = /^no$/i.test(comicInfoField(info, 'Manga'));
  const language = comicInfoField(info, 'LanguageISO') || 'ja';

  const book = new JSZip();
  book.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  book.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
  );

  const manifest: string[] = [];
  const spine: string[] = [];
  for (const [index, entry] of pages.entries()) {
    const extension = entry.name.split('.').pop()!.toLowerCase();
    const image = `images/p${index}.${extension}`;
    // Pictures are already compressed: stored as they are.
    book.file(`OEBPS/${image}`, await entry.async('uint8array'), { compression: 'STORE' });
    book.file(
      `OEBPS/p${index}.xhtml`,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${escapeXml(language)}" lang="${escapeXml(language)}">
<head><meta charset="UTF-8"/><title>${index + 1}</title></head>
<body style="margin:0;text-align:center"><img src="${image}" alt=""/></body>
</html>`,
    );
    manifest.push(`    <item id="img${index}" href="${image}" media-type="${IMAGE_TYPES[extension]}"${index === 0 ? ' properties="cover-image"' : ''}/>`);
    manifest.push(`    <item id="p${index}" href="p${index}.xhtml" media-type="application/xhtml+xml"/>`);
    spine.push(`    <itemref idref="p${index}"/>`);
  }

  book.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><meta charset="UTF-8"/><title>${escapeXml(title)}</title></head>
<body><nav epub:type="toc"><ol><li><a href="p0.xhtml">${escapeXml(title)}</a></li></ol></nav></body>
</html>`,
  );
  book.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:yomisuba:cbz:${escapeXml(title)}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:creator>${escapeXml(author)}</dc:creator>
    <dc:language>${escapeXml(language)}</dc:language>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>
  </metadata>
  <manifest>
    <item id="toc" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
${manifest.join('\n')}
  </manifest>
  <spine page-progression-direction="${leftToRight ? 'ltr' : 'rtl'}">
${spine.join('\n')}
  </spine>
</package>`,
  );

  const blob = await book.generateAsync({ type: 'blob', mimeType: 'application/epub+zip' });
  return { blob, title };
}
