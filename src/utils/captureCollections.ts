import { bookKeyOf } from './studyData';

/**
 * What is read from other apps is kept as a book of its own, named by the person (the title of the book
 * they read in Kindle, say): its history, favorites and searches show in "Vocabulary and notes" as a
 * book's. The name is kept for the next captures until it is changed.
 */
export const DEFAULT_CAPTURE_TITLE = 'Capturas de pantalla';
const CAPTURE_CREATOR = 'Yomisuba';
const CURRENT_KEY = 'yomisuba_capture_title';
const TITLES_KEY = 'yomisuba_capture_titles';
const MAX_TITLES = 20;

/** The key of a capture book's data. The default book keeps the key it always had. */
export const captureBookKey = (title: string): string => bookKeyOf(title.trim() || DEFAULT_CAPTURE_TITLE, CAPTURE_CREATOR);

/** The titles given before, most recent first. */
export function captureTitles(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(TITLES_KEY) || '[]');
    return Array.isArray(stored) ? stored.filter((title): title is string => typeof title === 'string' && Boolean(title.trim())) : [];
  } catch {
    return [];
  }
}

/** The title the captures are kept under now. */
export function currentCaptureTitle(): string {
  try {
    return localStorage.getItem(CURRENT_KEY)?.trim() || DEFAULT_CAPTURE_TITLE;
  } catch {
    return DEFAULT_CAPTURE_TITLE;
  }
}

/** Keeps the captures under this title from now on; remembered among the titles given. */
export function setCaptureTitle(title: string): string {
  const name = title.trim().replace(/\s+/g, ' ') || DEFAULT_CAPTURE_TITLE;
  try {
    localStorage.setItem(CURRENT_KEY, name);
    const titles = [name, ...captureTitles().filter((known) => known !== name)].slice(0, MAX_TITLES);
    localStorage.setItem(TITLES_KEY, JSON.stringify(titles));
  } catch {
    // At worst the title is not remembered for the next capture.
  }
  return name;
}
