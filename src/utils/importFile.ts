import { cbzToEpub } from './cbzToEpub';
import { decodeHtml, htmlToEpub } from './htmlToEpub';
import { decodeText, textToEpub } from './textToEpub';

// A comic book archive: checked first, since it is a ZIP too.
const isCbz = (file: File) => /\.cbz$/i.test(file.name) || /comicbook|cbz/i.test(file.type);
const isEpub = (file: File) => /\.epub$/i.test(file.name) || file.type.includes('epub') || file.type.includes('zip');
const isPlainText = (file: File) => /\.(txt|text)$/i.test(file.name) || file.type === 'text/plain';
const isHtml = (file: File) => /\.(html?|xhtml)$/i.test(file.name) || file.type === 'text/html' || file.type === 'application/xhtml+xml';

/** Whether the app can open this file: an EPUB, or a text, HTML or comic book (CBZ) file it converts. */
export const isImportable = (file: File): boolean => isCbz(file) || isEpub(file) || isPlainText(file) || isHtml(file);

export interface ImportLabels {
  /** Shown as the author of a text file that does not say. */
  textAuthor: string;
  /** Shown as the author of an HTML file that does not say. */
  htmlAuthor: string;
  /** Shown as the author of a comic book archive that does not say. */
  comicAuthor?: string;
}

/** The file as something the reader opens: an EPUB as it is, text, HTML and comic books converted to one. */
export async function importFileAsEpub(file: File, labels: ImportLabels): Promise<File> {
  const fallbackTitle = file.name.replace(/\.[^.]+$/, '');
  if (isCbz(file)) {
    const comic = await cbzToEpub(await file.arrayBuffer(), { fallbackTitle, author: labels.comicAuthor || 'CBZ' });
    return new File([comic.blob], `${comic.title}.epub`, { type: 'application/epub+zip' });
  }
  if (isEpub(file)) return file;
  const buffer = await file.arrayBuffer();
  const converted = isHtml(file)
    ? await htmlToEpub(decodeHtml(buffer, decodeText), { fallbackTitle, author: labels.htmlAuthor })
    : await textToEpub(decodeText(buffer), { fallbackTitle, author: labels.textAuthor });
  return new File([converted.blob], `${converted.title}.epub`, { type: 'application/epub+zip' });
}
