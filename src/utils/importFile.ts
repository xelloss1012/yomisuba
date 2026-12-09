import { cbzToEpub, isPagePictureName, picturesToEpub, sortPagePictures, titleOfPictures, zipIsEpub } from './cbzToEpub';
import { decodeHtml, htmlToEpub } from './htmlToEpub';
import { rarToEpub } from './rarToEpub';
import { decodeText, textToEpub } from './textToEpub';

// A comic book archive: checked first, since it is a ZIP too.
const isCbz = (file: File) => /\.cbz$/i.test(file.name) || /comicbook|cbz/i.test(file.type);
// A ZIP file: an EPUB or, if it is not one, a bundle of page pictures.
const isZip = (file: File) => /\.zip$/i.test(file.name);
// A comic book archive in RAR (CBR), or a plain RAR of pictures.
const isRar = (file: File) => /\.(cbr|rar)$/i.test(file.name) || /rar/i.test(file.type);
const isEpub = (file: File) => /\.epub$/i.test(file.name) || file.type.includes('epub') || file.type.includes('zip');
const isPlainText = (file: File) => /\.(txt|text)$/i.test(file.name) || file.type === 'text/plain';
const isHtml = (file: File) => /\.(html?|xhtml)$/i.test(file.name) || file.type === 'text/html' || file.type === 'application/xhtml+xml';

/** Whether the app can open this file: an EPUB, or a text, HTML or comic book (CBZ, CBR, ZIP, RAR) file it converts. */
export const isImportable = (file: File): boolean =>
  isCbz(file) || isRar(file) || isZip(file) || isEpub(file) || isPlainText(file) || isHtml(file);

export interface ImportLabels {
  /** Shown as the author of a text file that does not say. */
  textAuthor: string;
  /** Shown as the author of an HTML file that does not say. */
  htmlAuthor: string;
  /** Shown as the author of a comic book archive that does not say. */
  comicAuthor?: string;
}

const asEpubFile = (blob: Blob, title: string) => new File([blob], `${title}.epub`, { type: 'application/epub+zip' });

/** The file as something the reader opens: an EPUB as it is, text, HTML and comic books converted to one. */
export async function importFileAsEpub(file: File, labels: ImportLabels): Promise<File> {
  const fallbackTitle = file.name.replace(/\.[^.]+$/, '');
  if (isRar(file)) {
    const comic = await rarToEpub(await file.arrayBuffer(), { fallbackTitle, author: labels.comicAuthor || 'CBR' });
    return asEpubFile(comic.blob, comic.title);
  }
  if (isCbz(file) || (isZip(file) && !(await zipIsEpub(await file.arrayBuffer())))) {
    const comic = await cbzToEpub(await file.arrayBuffer(), { fallbackTitle, author: labels.comicAuthor || 'CBZ' });
    return asEpubFile(comic.blob, comic.title);
  }
  if (isEpub(file)) return file;
  const buffer = await file.arrayBuffer();
  const converted = isHtml(file)
    ? await htmlToEpub(decodeHtml(buffer, decodeText), { fallbackTitle, author: labels.htmlAuthor })
    : await textToEpub(decodeText(buffer), { fallbackTitle, author: labels.textAuthor });
  return asEpubFile(converted.blob, converted.title);
}

const isPicture = (file: File) => file.type.startsWith('image/') || isPagePictureName(file.name);

/**
 * Loose pictures (the pages of a comic chosen together, or a folder of them) as one book, the pages in
 * the order of their names. Null when none of the files is a picture.
 */
export async function importPicturesAsEpub(files: File[], labels: { fallbackTitle: string; author: string }): Promise<File | null> {
  // The path within a chosen folder, when the browser gives it, orders the pages and names the book.
  // Pictures picked without an extension the book knows (a phone's gallery) are named by their type.
  const named = files
    .filter(isPicture)
    .map((file) => {
      const name = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      return { file, name: isPagePictureName(name) ? name : `${name}.${file.type.split('/')[1] || ''}` };
    })
    .filter(({ name }) => isPagePictureName(name));
  if (!named.length) return null;
  const sorted = sortPagePictures(named);
  const pages = await Promise.all(sorted.map(async ({ file, name }) => ({ name, data: new Uint8Array(await file.arrayBuffer()) })));
  const title = titleOfPictures(sorted.map(({ name }) => name), labels.fallbackTitle);
  return asEpubFile(await picturesToEpub(pages, { title, author: labels.author }), title);
}
