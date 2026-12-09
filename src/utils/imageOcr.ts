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
      .replace(/^[、。，．・]+/, '');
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

/**
 * The Japanese text of a cut of a picture. A cut taller than it is wide is read as vertical text (the
 * columns of a speech bubble); otherwise as horizontal lines.
 */
export async function readImageTextWithOcr(crop: CroppedRegion): Promise<string> {
  const vertical = crop.height >= crop.width * 0.8;
  const { PSM } = await import('tesseract.js');
  const worker = await workerFor(vertical ? 'jpn_vert' : 'jpn');
  await worker.setParameters({
    tessedit_pageseg_mode: vertical ? PSM.SINGLE_BLOCK_VERT_TEXT : PSM.SINGLE_BLOCK,
    preserve_interword_spaces: '0',
  });
  const picture = await withoutFrameLines(crop.dataUrl).catch(() => crop.dataUrl);
  const { data } = await worker.recognize(picture);
  return cleanOcrText(data.text || '');
}
