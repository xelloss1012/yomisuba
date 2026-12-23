import type { AiProvider, ImageTextReader, ReaderSettingsState } from '../types/epub';
import {
  AI_VISION_PROVIDERS,
  DEFAULT_OPENROUTER_MODEL,
  readImageTextWithAi,
  resolveOpenRouterModel,
} from './aiTranslation';
import { readImageTextWithOcr, TextDirection } from './imageOcr';
import { CroppedRegion, normalizeReadText } from './imageText';

type ReadingSettings = Pick<ReaderSettingsState, 'aiApiKeys' | 'openRouterModel' | 'imageTextReader'>;

/** The AI that reads pictures, among those with a key: the first in the settings' order. */
export const visionProviderOf = (aiApiKeys: ReaderSettingsState['aiApiKeys']): AiProvider | undefined =>
  (['gemini', 'openai', 'deepseek', 'openrouter'] as AiProvider[])
    .find((provider) => AI_VISION_PROVIDERS.includes(provider) && Boolean(aiApiKeys[provider]?.trim()));

/** What reads pictures: as set, or, unset, the AI when there is a key for one that sees, otherwise OCR. */
export const imageTextReaderOf = (settings: ReadingSettings): ImageTextReader =>
  settings.imageTextReader ?? (visionProviderOf(settings.aiApiKeys) ? 'ai' : 'ocr');

/** The text read, and, read by OCR, which way it took the text to run. */
export interface CropReading {
  text: string;
  vertical?: boolean;
}

/**
 * The text of a cut of a picture, read by OCR on the device or by an AI that sees. The AI is used only
 * with a key for it; without one, OCR reads. OCR finds which way the text runs, unless it is told.
 * Throws when the reading fails.
 */
export async function readCropText(
  crop: CroppedRegion,
  reader: ImageTextReader,
  settings: ReadingSettings,
  direction: TextDirection = 'auto',
): Promise<CropReading> {
  const provider = visionProviderOf(settings.aiApiKeys);
  const apiKey = provider ? settings.aiApiKeys[provider]?.trim() : undefined;
  if (reader === 'ocr' || !provider || !apiKey) {
    const reading = await readImageTextWithOcr(crop, direction);
    return { text: normalizeReadText(reading.text), vertical: reading.vertical };
  }
  const model = provider === 'openrouter'
    ? await resolveOpenRouterModel(settings.openRouterModel?.trim() || DEFAULT_OPENROUTER_MODEL)
    : undefined;
  return { text: normalizeReadText(await readImageTextWithAi(provider, apiKey, crop, model)) };
}
