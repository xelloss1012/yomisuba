import type { AiImage } from './aiTranslation';

/**
 * Cutting a region out of the pictures of a page, for the text in it to be read.
 *
 * Regions and boxes are in the coordinates of the page's frame (its own document), whatever zoom or
 * scaling shows it on screen.
 */

export interface FrameRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

type PageImageElement = HTMLImageElement | SVGImageElement;

interface PageImage {
  element: PageImageElement;
  source: string;
  /** Where the picture itself is drawn: the box less the margins its aspect leaves ("contain"). */
  drawn: FrameRect;
  naturalWidth: number;
  naturalHeight: number;
}

const XLINK = 'http://www.w3.org/1999/xlink';

const sourceOf = (element: PageImageElement): string => {
  if (element instanceof HTMLImageElement || element.tagName.toLowerCase() === 'img') {
    return (element as HTMLImageElement).currentSrc || (element as HTMLImageElement).src;
  }
  const href = element.getAttribute('href') || element.getAttributeNS(XLINK, 'href') || '';
  try {
    return new URL(href, element.ownerDocument.baseURI).href;
  } catch {
    return href;
  }
};

const loadPicture = (source: string): Promise<HTMLImageElement> => new Promise((resolve, reject) => {
  const picture = new Image();
  picture.onload = () => resolve(picture);
  picture.onerror = () => reject(new Error('The picture could not be loaded.'));
  picture.src = source;
});

const contain = (box: FrameRect, width: number, height: number): FrameRect => {
  if (!width || !height || !box.width || !box.height) return box;
  const scale = Math.min(box.width / width, box.height / height);
  const drawnWidth = width * scale;
  const drawnHeight = height * scale;
  return {
    left: box.left + (box.width - drawnWidth) / 2,
    top: box.top + (box.height - drawnHeight) / 2,
    width: drawnWidth,
    height: drawnHeight,
  };
};

const overlap = (a: FrameRect, b: FrameRect): FrameRect | null => {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.left + a.width, b.left + b.width);
  const bottom = Math.min(a.top + a.height, b.top + b.height);
  return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null;
};

/** The pictures on screen in the page's frame, large enough to hold text. */
export async function findPageImages(doc: Document, frameWidth: number, frameHeight: number): Promise<PageImage[]> {
  const screen = { left: 0, top: 0, width: frameWidth, height: frameHeight };
  const elements = Array.from(doc.querySelectorAll<PageImageElement>('img, svg image'));
  const images: PageImage[] = [];
  for (const element of elements) {
    const rect = element.getBoundingClientRect();
    const box = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    if (box.width < 60 || box.height < 60 || !overlap(box, screen)) continue;
    const source = sourceOf(element);
    if (!source) continue;
    let naturalWidth = element instanceof HTMLImageElement ? element.naturalWidth : 0;
    let naturalHeight = element instanceof HTMLImageElement ? element.naturalHeight : 0;
    if (!naturalWidth || !naturalHeight) {
      try {
        const picture = await loadPicture(source);
        naturalWidth = picture.naturalWidth;
        naturalHeight = picture.naturalHeight;
      } catch {
        continue;
      }
    }
    images.push({ element, source, drawn: contain(box, naturalWidth, naturalHeight), naturalWidth, naturalHeight });
  }
  return images;
}

/** Whether the visible part of the page shows a picture large enough to hold text. */
export function pageShowsImage(doc: Document, frameWidth: number, frameHeight: number): boolean {
  const screen = { left: 0, top: 0, width: frameWidth, height: frameHeight };
  return Array.from(doc.querySelectorAll<PageImageElement>('img, svg image')).some((element) => {
    const rect = element.getBoundingClientRect();
    const seen = overlap({ left: rect.left, top: rect.top, width: rect.width, height: rect.height }, screen);
    return Boolean(seen && seen.width >= 120 && seen.height >= 120);
  });
}

export interface CroppedRegion extends AiImage {
  /** For showing the cut beside its text. */
  dataUrl: string;
  width: number;
  height: number;
}

/**
 * The part of the page's pictures inside a region, at the pictures' own resolution (small regions are
 * enlarged, which helps reading small print). Null when the region covers no picture.
 */
export async function cropPageRegion(doc: Document, region: FrameRect, frameWidth: number, frameHeight: number): Promise<CroppedRegion | null> {
  const images = await findPageImages(doc, frameWidth, frameHeight);
  // The picture the region covers most.
  const best = images
    .map((image) => ({ image, part: overlap(image.drawn, region) }))
    .filter((item): item is { image: PageImage; part: FrameRect } => Boolean(item.part))
    .sort((a, b) => b.part.width * b.part.height - a.part.width * a.part.height)[0];
  if (!best) return null;

  const { image, part } = best;
  const scaleX = image.naturalWidth / image.drawn.width;
  const scaleY = image.naturalHeight / image.drawn.height;
  const sourceX = (part.left - image.drawn.left) * scaleX;
  const sourceY = (part.top - image.drawn.top) * scaleY;
  const sourceWidth = part.width * scaleX;
  const sourceHeight = part.height * scaleY;
  if (sourceWidth < 4 || sourceHeight < 4) return null;

  // Up to 1600 pixels on the long side, never more than three times enlarged.
  const output = Math.min(3, 1600 / Math.max(sourceWidth, sourceHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sourceWidth * output));
  canvas.height = Math.max(1, Math.round(sourceHeight * output));
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = 'high';
  const picture = await loadPicture(image.source);
  context.drawImage(picture, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
  return { mimeType: 'image/jpeg', base64: dataUrl.slice(dataUrl.indexOf(',') + 1), dataUrl, width: canvas.width, height: canvas.height };
}

/** Vertical presentation forms that a transcription may keep, as the ordinary marks. */
export const normalizeReadText = (text: string): string => text
  .replace(/︑/g, '、').replace(/︒/g, '。').replace(/﹁/g, '「').replace(/﹂/g, '」')
  .replace(/﹃/g, '『').replace(/﹄/g, '』').replace(/︙/g, '…').replace(/︱/g, 'ー')
  .replace(/︵/g, '（').replace(/︶/g, '）').replace(/︕/g, '！').replace(/︖/g, '？')
  .trim();
