import type { CroppedRegion } from './imageText';

/**
 * Reading the text of a picture on the device, with Tesseract (OCR), instead of an AI: free and offline,
 * less accurate. Tesseract's engine and its Japanese models are downloaded the first time it is used
 * (about 10 MB, from the jsDelivr CDN, which Tesseract.js uses by default), and kept by Tesseract in the
 * app's storage; no text or picture leaves the device.
 */

type TesseractWorker = Awaited<ReturnType<typeof import('tesseract.js')['createWorker']>>;

const workers = new Map<string, Promise<TesseractWorker>>();
const idleTimers = new Map<string, number>();
// A worker holds the engine and its model in memory: it is let go after a while without use.
const IDLE_MS = 2 * 60 * 1000;

const workerFor = (language: 'jpn' | 'jpn_vert'): Promise<TesseractWorker> => {
  let worker = workers.get(language);
  if (!worker) {
    worker = import('tesseract.js').then(({ createWorker, OEM }) => createWorker(language, OEM.LSTM_ONLY));
    workers.set(language, worker);
    worker.catch(() => workers.delete(language));
  }
  window.clearTimeout(idleTimers.get(language));
  idleTimers.set(language, window.setTimeout(() => {
    const idle = workers.get(language);
    workers.delete(language);
    idleTimers.delete(language);
    void idle?.then((done) => done.terminate()).catch(() => undefined);
  }, IDLE_MS));
  return worker;
};

const JAPANESE_CHAR = /[　-ヿ㐀-鿿豈-﫿＀-￯々〆〇]/;

/**
 * Tesseract's text as Japanese is written: one line per block, and in Japanese no spaces between
 * characters and full-width ！ and ？ (Tesseract reads them as ASCII, with spaces around).
 */
export const cleanOcrText = (text: string): string => text
  .split(/\n\s*\n/)
  .map((block) => {
    const joined = block.replace(/\s*\n\s*/g, '').trim();
    const characters = Array.from(joined.replace(/\s/g, ''));
    const japanese = characters.filter((char) => JAPANESE_CHAR.test(char)).length;
    if (!characters.length || japanese / characters.length < 0.5) return joined.replace(/\s+/g, ' ');
    return joined
      .replace(/\s+/g, '')
      .replace(/!/g, '！').replace(/\?/g, '？')
      // Bits of lines read as bars, and marks that no text starts with.
      .replace(/[|｜¦]/g, '')
      .replace(/^[、。，．・]+/, '')
      .replace(/[,.'`"]+$/, '');
  })
  .filter(Boolean)
  .join('\n');

const loadImage = (source: string): Promise<HTMLImageElement> => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error('The picture could not be loaded.'));
  image.src = source;
});

/**
 * The cut in grey, without the long straight lines of panel and caption frames: Tesseract takes such a
 * line for a column of text and loses the real ones. No column or row of text is dark over most of the
 * picture's height or width; a frame line is.
 */
export async function withoutFrameLines(source: string): Promise<string> {
  const image = await loadImage(source);
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return source;
  context.drawImage(image, 0, 0);
  const { width, height } = canvas;
  const pixels = context.getImageData(0, 0, width, height);
  const data = pixels.data;
  const grey = new Uint8ClampedArray(width * height);
  for (let index = 0; index < grey.length; index += 1) {
    grey[index] = (data[index * 4] * 299 + data[index * 4 + 1] * 587 + data[index * 4 + 2] * 114) / 1000;
  }
  const columns = new Uint32Array(width);
  const rows = new Uint32Array(height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (grey[y * width + x] < 110) {
        columns[x] += 1;
        rows[y] += 1;
      }
    }
  }
  // A line darkens most of its run; it is wiped together with a pixel on each side (its antialiasing).
  const wipeColumn = new Uint8Array(width);
  const wipeRow = new Uint8Array(height);
  for (let x = 0; x < width; x += 1) {
    if (columns[x] > height * 0.6) {
      for (let near = Math.max(0, x - 1); near <= Math.min(width - 1, x + 1); near += 1) wipeColumn[near] = 1;
    }
  }
  for (let y = 0; y < height; y += 1) {
    if (rows[y] > width * 0.6) {
      for (let near = Math.max(0, y - 1); near <= Math.min(height - 1, y + 1); near += 1) wipeRow[near] = 1;
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const value = wipeColumn[x] || wipeRow[y] ? 255 : grey[index];
      data[index * 4] = value;
      data[index * 4 + 1] = value;
      data[index * 4 + 2] = value;
    }
  }
  context.putImageData(pixels, 0, 0);
  return canvas.toDataURL('image/png');
}

interface GreyPicture {
  width: number;
  height: number;
  grey: Uint8ClampedArray;
}

const greyPicture = async (source: string): Promise<GreyPicture> => {
  const image = await loadImage(source);
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('No canvas.');
  context.drawImage(image, 0, 0);
  const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const grey = new Uint8ClampedArray(canvas.width * canvas.height);
  for (let index = 0; index < grey.length; index += 1) {
    grey[index] = (data[index * 4] * 299 + data[index * 4 + 1] * 587 + data[index * 4 + 2] * 114) / 1000;
  }
  return { width: canvas.width, height: canvas.height, grey };
};

interface Region {
  area: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  touchesEdge: boolean;
}

/** The 4-connected regions of the pixels for which `inside` holds: a label per pixel (0: none) and each region. */
const regionsOf = (width: number, height: number, inside: (index: number) => boolean) => {
  const labels = new Int32Array(width * height);
  const regions: Region[] = [];
  const stack = new Int32Array(width * height);
  for (let start = 0; start < labels.length; start += 1) {
    if (labels[start] || !inside(start)) continue;
    const label = regions.length + 1;
    const region: Region = { area: 0, left: width, top: height, right: 0, bottom: 0, touchesEdge: false };
    let size = 0;
    stack[size++] = start;
    labels[start] = label;
    while (size) {
      const index = stack[--size];
      const x = index % width;
      const y = (index - x) / width;
      region.area += 1;
      if (x < region.left) region.left = x;
      if (x > region.right) region.right = x;
      if (y < region.top) region.top = y;
      if (y > region.bottom) region.bottom = y;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) region.touchesEdge = true;
      const next = [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, y > 0 ? index - width : -1, y < height - 1 ? index + width : -1];
      for (const neighbour of next) {
        if (neighbour >= 0 && !labels[neighbour] && inside(neighbour)) {
          labels[neighbour] = label;
          stack[size++] = neighbour;
        }
      }
    }
    regions.push(region);
  }
  return { labels, regions };
};

/**
 * The speech bubbles of a cut: the large white areas closed by an outline (not reaching the cut's edge),
 * each with what lies inside it (its text). Everything else (the drawing, screentones, faces' lines)
 * is what Tesseract reads as nonsense.
 */
export const findBubbles = (picture: GreyPicture) => {
  const { width, height, grey } = picture;
  const total = width * height;
  const white = regionsOf(width, height, (index) => grey[index] >= 200);
  const isWall = new Uint8Array(total);
  let walls = 0;
  white.regions.forEach((region, index) => {
    const wide = region.right - region.left >= width * 0.08 && region.bottom - region.top >= height * 0.08;
    if (region.touchesEdge || region.area < total * 0.01 || !wide) return;
    const label = index + 1;
    for (let pixel = 0; pixel < total; pixel += 1) if (white.labels[pixel] === label) isWall[pixel] = 1;
    walls += 1;
  });
  if (!walls) return [];
  // What can be reached from the cut's edge without crossing a bubble is outside every bubble.
  const outside = regionsOf(width, height, (index) => !isWall[index]);
  const reachable = new Uint8Array(outside.regions.length + 1);
  outside.regions.forEach((region, index) => { if (region.touchesEdge) reachable[index + 1] = 1; });
  const inBubble = (index: number) => Boolean(isWall[index] || !reachable[outside.labels[index]]);
  const bubbles = regionsOf(width, height, inBubble);
  return bubbles.regions
    .map((region, index) => ({ region, label: index + 1, labels: bubbles.labels }))
    .filter(({ region }) => region.area >= total * 0.01);
};

type Bubble = ReturnType<typeof findBubbles>[number];

/** A bubble alone on white, as grey levels, with its text columns when the text is vertical. */
/** Which way the text of a picture runs: found from its ink, or as the person says. */
export type TextDirection = 'auto' | 'vertical' | 'horizontal';

interface BubbleInk {
  width: number;
  height: number;
  ink: Uint8ClampedArray;
  /** Whether the text runs in columns (top to bottom, right to left) or in lines (left to right). */
  vertical: boolean;
  /** Whether that was told or clear from the shape, rather than assumed. */
  sure: boolean;
  /** The text columns, right to left; empty for horizontal text. */
  columns: Array<{ from: number; to: number }>;
  /** The size of a character. */
  textWidth: number;
}

/** The runs of columns (or of rows) of pixels with ink, with how much ink each holds. */
const inkRuns = (ink: Uint8ClampedArray, width: number, height: number, alongX: boolean) => {
  const length = alongX ? width : height;
  const counts = new Uint32Array(length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) if (ink[y * width + x] < 128) counts[alongX ? x : y] += 1;
  }
  const runs: Array<{ from: number; to: number; weight: number }> = [];
  for (let at = 0; at < length; at += 1) {
    if (!counts[at]) continue;
    const last = runs[runs.length - 1];
    if (last && last.to === at - 1) {
      last.to = at;
      last.weight += counts[at];
    } else {
      runs.push({ from: at, to: at, weight: counts[at] });
    }
  }
  return runs;
};

/**
 * Which way text runs, when its shape tells: a block much taller than wide is one column, one much wider
 * than tall is one line. Otherwise (several lines) its shape does not tell: characters stand on a grid
 * in both writings, so the gaps between columns and between rows look alike. Null then.
 */
export const directionByShape = (
  columnRuns: Array<{ from: number; to: number }>,
  rowRuns: Array<{ from: number; to: number }>,
): boolean | null => {
  if (!columnRuns.length || !rowRuns.length) return null;
  const inkWidth = columnRuns[columnRuns.length - 1].to - columnRuns[0].from + 1;
  const inkHeight = rowRuns[rowRuns.length - 1].to - rowRuns[0].from + 1;
  if (inkHeight > inkWidth * 2.5) return true;
  if (inkWidth > inkHeight * 2.5) return false;
  return null;
};

/**
 * One bubble alone on white, its furigana taken out (the lines much thinner than the text's own: columns
 * beside vertical text, rows above horizontal text), whose kana Tesseract would mix into the text.
 */
const bubbleInk = (picture: GreyPicture, bubble: Bubble, direction: TextDirection): BubbleInk => {
  const { region, label, labels } = bubble;
  const width = region.right - region.left + 1;
  const height = region.bottom - region.top + 1;
  const ink = new Uint8ClampedArray(width * height).fill(255);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const source = (region.top + y) * picture.width + region.left + x;
      if (labels[source] === label) ink[y * width + x] = picture.grey[source];
    }
  }
  // The size of a character, from the strokes themselves: the typical size of the larger blots of ink.
  // (Columns of two bubbles side by side, at different heights, overlap and cannot tell it.)
  const blots = regionsOf(width, height, (index) => ink[index] < 128).regions
    .map((blot) => Math.max(blot.right - blot.left + 1, blot.bottom - blot.top + 1))
    .filter((size) => size >= 3)
    .sort((a, b) => a - b);
  const largest = blots[Math.floor(blots.length * 0.9)] || 0;
  const typical = blots.filter((size) => size >= largest * 0.6);
  const textWidth = typical[Math.floor(typical.length / 2)] || 0;
  const columnRuns = inkRuns(ink, width, height, true);
  const rowRuns = inkRuns(ink, width, height, false);
  const byShape = directionByShape(columnRuns, rowRuns);
  const vertical = direction === 'auto' ? byShape ?? true : direction === 'vertical';
  const sure = direction !== 'auto' || byShape !== null;
  if (!textWidth) return { width, height, ink, vertical, sure, columns: [], textWidth };

  // Furigana: the lines across the text's direction much thinner than a character.
  const lines = vertical ? columnRuns : rowRuns;
  const kept: Array<{ from: number; to: number }> = [];
  for (const line of lines) {
    if (line.to - line.from + 1 < textWidth * 0.62) {
      for (let at = line.from; at <= line.to; at += 1) {
        if (vertical) for (let y = 0; y < height; y += 1) ink[y * width + at] = 255;
        else for (let x = 0; x < width; x += 1) ink[at * width + x] = 255;
      }
      continue;
    }
    // A line split by a thin gap (a character's strokes) stays one line.
    const last = kept[kept.length - 1];
    if (last && line.from - last.to <= textWidth * 0.2) last.to = line.to;
    else kept.push({ from: line.from, to: line.to });
  }
  return { width, height, ink, vertical, sure, columns: vertical ? kept.reverse() : [], textWidth };
};

/**
 * A part of a bubble (from one column to another) as a picture for Tesseract: trimmed to its ink, with a
 * white margin, enlarged until characters are some 44 pixels across, the size it reads best.
 */
const inkPicture = (bubble: BubbleInk, from = 0, to = bubble.width - 1): string => {
  const pad = Math.max(4, Math.round(bubble.textWidth * 0.3));
  const left = Math.max(0, from - pad);
  const right = Math.min(bubble.width - 1, to + pad);
  let top = 0;
  let bottom = bubble.height - 1;
  const rowHasInk = (y: number) => {
    for (let x = left; x <= right; x += 1) if (bubble.ink[y * bubble.width + x] < 128) return true;
    return false;
  };
  while (top < bottom && !rowHasInk(top)) top += 1;
  while (bottom > top && !rowHasInk(bottom)) bottom -= 1;
  const margin = Math.max(6, pad);
  const width = right - left + 1;
  const height = bottom - top + 1;
  const small = document.createElement('canvas');
  small.width = width + margin * 2;
  small.height = height + margin * 2;
  const smallContext = small.getContext('2d')!;
  const pixels = smallContext.createImageData(small.width, small.height);
  pixels.data.fill(255);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const target = ((y + margin) * small.width + x + margin) * 4;
      const value = bubble.ink[(top + y) * bubble.width + left + x];
      pixels.data[target] = value;
      pixels.data[target + 1] = value;
      pixels.data[target + 2] = value;
    }
  }
  smallContext.putImageData(pixels, 0, 0);
  const scale = bubble.textWidth ? Math.min(3, Math.max(1, 44 / bubble.textWidth)) : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(small.width * scale);
  canvas.height = Math.round(small.height * scale);
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(small, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
};

/** Bubbles in the order a manga is read: right to left, and top to bottom when one is above the other. */
const readingOrder = (a: Bubble, b: Bubble): number => {
  const overlap = Math.min(a.region.right, b.region.right) - Math.max(a.region.left, b.region.left);
  const narrower = Math.min(a.region.right - a.region.left, b.region.right - b.region.left);
  if (overlap > narrower * 0.5) return a.region.top - b.region.top;
  return b.region.right - a.region.right;
};

const japaneseShare = (text: string) => {
  const characters = Array.from(text.replace(/\s/g, ''));
  return characters.length ? characters.filter((char) => JAPANESE_CHAR.test(char)).length / characters.length : 0;
};

const recognize = async (picture: string, vertical: boolean) => {
  const { PSM } = await import('tesseract.js');
  const worker = await workerFor(vertical ? 'jpn_vert' : 'jpn');
  await worker.setParameters({
    tessedit_pageseg_mode: vertical ? PSM.SINGLE_BLOCK_VERT_TEXT : PSM.SINGLE_BLOCK,
    preserve_interword_spaces: '0',
  });
  const { data } = await worker.recognize(picture);
  return { text: cleanOcrText(data.text || ''), confidence: data.confidence };
};

/**
 * A bubble's text, read whole and, when it is vertical text in several columns, also column by column
 * (right to left): whole reads clean columns best, one by one reads columns at different heights (two
 * bubbles touching) best. The reading Tesseract is surer of is kept.
 */
const readBubble = async (bubble: BubbleInk) => {
  const whole = await recognize(inkPicture(bubble), bubble.vertical);
  if (!bubble.vertical || bubble.columns.length < 2) return whole;
  let text = '';
  let confidence = 0;
  for (const column of bubble.columns) {
    const read = await recognize(inkPicture(bubble, column.from, column.to), true);
    text += read.text;
    confidence += read.confidence;
  }
  const byColumn = { text, confidence: confidence / bubble.columns.length };
  return byColumn.confidence > whole.confidence ? byColumn : whole;
};

/** What OCR read, and which way it took the text to run. */
export interface OcrReading {
  text: string;
  vertical: boolean;
}

/**
 * A bubble read the way it is told, or found from its shape; when its shape does not tell, it is read
 * both ways and the reading Tesseract is surer of, and that looks more like Japanese, is kept (text read
 * the wrong way round comes out as nonsense, with low confidence).
 */
const readInk = async (picture: GreyPicture, bubble: Bubble, direction: TextDirection) => {
  const first = bubbleInk(picture, bubble, direction);
  if (!first.textWidth) return null;
  const read = await readBubble(first);
  const reading = { ...read, vertical: first.vertical };
  if (first.sure) return reading;
  const other = bubbleInk(picture, bubble, first.vertical ? 'horizontal' : 'vertical');
  const otherRead = { ...(await readBubble(other)), vertical: other.vertical };
  const score = (candidate: { text: string; confidence: number }) => candidate.confidence * japaneseShare(candidate.text);
  return score(otherRead) > score(reading) ? otherRead : reading;
};

/**
 * The Japanese text of a cut of a picture. Its speech bubbles are read one by one, alone, without their
 * furigana, vertical text column by column; what reads as nonsense (a face taken for a bubble) is left
 * out. A cut with no bubble found (drawn tightly inside one) is read whole. Which way the text runs is
 * found for each bubble, unless the person says it.
 */
export async function readImageTextWithOcr(crop: CroppedRegion, direction: TextDirection = 'auto'): Promise<OcrReading> {
  const picture = await greyPicture(crop.dataUrl).catch(() => null);
  const bubbles = picture ? findBubbles(picture).sort(readingOrder) : [];
  let vertical: boolean | null = null;
  if (picture && bubbles.length) {
    const texts: string[] = [];
    for (const bubble of bubbles) {
      const reading = await readInk(picture, bubble, direction);
      // A white area with nothing written in it, or nonsense (a face taken for a bubble).
      if (!reading || !reading.text || reading.confidence < 40 || japaneseShare(reading.text) < 0.6) continue;
      texts.push(reading.text);
      vertical ??= reading.vertical;
    }
    if (texts.length) return { text: texts.join('\n'), vertical: vertical ?? true };
  }
  // No bubble: the whole cut, without the lines of frames, as one block.
  const whole = await greyPicture(await withoutFrameLines(crop.dataUrl).catch(() => crop.dataUrl));
  const all = {
    region: { area: whole.width * whole.height, left: 0, top: 0, right: whole.width - 1, bottom: whole.height - 1, touchesEdge: true },
    label: 1,
    labels: new Int32Array(whole.width * whole.height).fill(1),
  };
  const reading = await readInk(whole, all, direction);
  return { text: reading?.text ?? '', vertical: reading?.vertical ?? true };
}
