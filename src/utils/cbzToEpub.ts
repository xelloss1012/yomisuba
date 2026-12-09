import JSZip from 'jszip';

/**
 * Pictures as a book: a comic book archive (CBZ, or a plain ZIP of page pictures) or loose pictures (a
 * folder of them) become an EPUB of picture pages, one page per picture, so that the reader opens them as
 * any other book.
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

/** A picture of a page: its name (which orders the pages) and its bytes. */
export interface PagePicture {
  name: string;
  data: Uint8Array;
}

const extensionOf = (name: string) => name.split('.').pop()?.toLowerCase() || '';

export const isPagePictureName = (name: string): boolean => Boolean(IMAGE_TYPES[extensionOf(name)]);

/** Pages in the order of their names, numbers read as numbers (2 before 10). */
export const sortPagePictures = <T extends { name: string }>(pages: T[]): T[] =>
  [...pages].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

/** Whether a ZIP archive is an EPUB (which is a ZIP too) rather than a bundle of pictures. */
export async function zipIsEpub(data: ArrayBuffer): Promise<boolean> {
  const archive = await JSZip.loadAsync(data);
  return Boolean(archive.file('META-INF/container.xml') || archive.file('mimetype'));
}

interface BookDetails {
  title: string;
  author: string;
  leftToRight?: boolean;
  language?: string;
}

/** Pictures as an EPUB of picture pages, one per picture, in the order given. */
export async function picturesToEpub(pages: PagePicture[], details: BookDetails): Promise<Blob> {
  if (!pages.length) throw new Error('There are no pictures.');
  const { title, author } = details;
  const language = details.language || 'ja';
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
  pages.forEach((page, index) => {
    const extension = extensionOf(page.name);
    const image = `images/p${index}.${extension}`;
    // Pictures are already compressed: stored as they are.
    book.file(`OEBPS/${image}`, page.data, { compression: 'STORE' });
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
  });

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
    <dc:identifier id="bookid">urn:yomisuba:pictures:${escapeXml(title)}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:creator>${escapeXml(author)}</dc:creator>
    <dc:language>${escapeXml(language)}</dc:language>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>
  </metadata>
  <manifest>
    <item id="toc" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
${manifest.join('\n')}
  </manifest>
  <spine page-progression-direction="${details.leftToRight ? 'ltr' : 'rtl'}">
${spine.join('\n')}
  </spine>
</package>`,
  );

  return book.generateAsync({ type: 'blob', mimeType: 'application/epub+zip' });
}

/**
 * The files of a comic book archive (whatever the archive: ZIP or RAR) as an EPUB of picture pages: its
 * pictures in the order of their names, junk left out, and the details of its ComicInfo.xml.
 */
export async function comicFilesToEpub(files: PagePicture[], options: CbzOptions): Promise<{ blob: Blob; title: string }> {
  const pages = sortPagePictures(files.filter((file) => !/(^|\/)(__MACOSX|\.)/.test(file.name) && isPagePictureName(file.name)));
  if (!pages.length) throw new Error('The archive has no pictures.');
  const infoFile = files.find((file) => /(^|\/)comicinfo\.xml$/i.test(file.name));
  const info = infoFile ? new TextDecoder().decode(infoFile.data) : '';
  const series = comicInfoField(info, 'Series');
  const number = comicInfoField(info, 'Number');
  const title = comicInfoField(info, 'Title')
    || (series ? `${series}${number ? ` ${number}` : ''}` : '')
    || options.fallbackTitle;
  const author = comicInfoField(info, 'Writer') || comicInfoField(info, 'Penciller') || options.author;
  const blob = await picturesToEpub(pages, {
    title,
    author,
    // Manga reads from right to left unless the archive says otherwise.
    leftToRight: /^no$/i.test(comicInfoField(info, 'Manga')),
    language: comicInfoField(info, 'LanguageISO') || 'ja',
  });
  return { blob, title };
}

/** A comic book archive (CBZ, or a plain ZIP of pictures) as an EPUB of picture pages. */
export async function cbzToEpub(data: ArrayBuffer, options: CbzOptions): Promise<{ blob: Blob; title: string }> {
  const archive = await JSZip.loadAsync(data);
  const wanted = Object.values(archive.files)
    .filter((entry) => !entry.dir && (isPagePictureName(entry.name) || /(^|\/)comicinfo\.xml$/i.test(entry.name)));
  const files = await Promise.all(wanted.map(async (entry) => ({ name: entry.name, data: await entry.async('uint8array') })));
  return comicFilesToEpub(files, options);
}

/**
 * The title of a set of loose pictures: their folder's name when the browser gives it (a chosen folder),
 * otherwise what their names share before the page numbers ("Naruto_v01_p001.jpg" … → "Naruto_v01").
 */
export const titleOfPictures = (names: string[], fallback: string): string => {
  const folder = names.find((name) => name.includes('/'))?.split('/').slice(-2, -1)[0];
  if (folder) return folder;
  const stems = names.map((name) => name.replace(/\.[^.]+$/, ''));
  let shared = stems[0] || '';
  for (const stem of stems.slice(1)) {
    while (shared && !stem.startsWith(shared)) shared = shared.slice(0, -1);
  }
  shared = shared.replace(/[\s_\-.(（[［]*[pP]?\d*$/, '').replace(/[\s_\-.]+$/, '');
  return shared || fallback;
};
