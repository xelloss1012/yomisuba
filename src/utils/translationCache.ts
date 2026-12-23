import { AiProvider } from '../types/epub';
import { TranslationLanguage } from './i18n';

type TranslationProvider = 'google' | AiProvider;

interface CachedTranslation {
  cacheKey: string;
  provider: TranslationProvider;
  text: string;
  translation: string;
  createdAt: number;
  lastUsedAt: number;
}

const STORAGE_KEY = 'yomisuba_translation_cache_v1';
const MAX_ENTRIES = 100;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function fingerprint(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

// The target language is part of the key: the same text translated into another
// language is a different translation.
function createCacheKey(
  provider: TranslationProvider,
  targetLanguage: TranslationLanguage,
  text: string,
  apiKey = '',
  model = '',
): string {
  return `${provider}:${targetLanguage}:${fingerprint(apiKey)}:${model ? `${model}:` : ''}${text.trim()}`;
}

// Earlier versions kept Google's failures as if they were translations, so that the text kept failing
// for a week: those entries are dropped (the "could not translate" text of each interface language).
const FAILED_TRANSLATIONS = new Set([
  'Text konnte nicht übersetzt werden.',
  'Could not translate text.',
  'No se pudo traducir el texto.',
  'Impossible de traduire le texte.',
  'Impossibile tradurre il testo.',
  '翻訳できませんでした。',
  '텍스트를 번역할 수 없습니다.',
  'Không thể dịch văn bản.',
  '翻译文本失败。',
]);

function readEntries(): CachedTranslation[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const entries = raw ? JSON.parse(raw) as CachedTranslation[] : [];
    if (!Array.isArray(entries)) return [];
    const cutoff = Date.now() - MAX_AGE_MS;
    return entries.filter((entry) =>
      entry &&
      typeof entry.cacheKey === 'string' &&
      typeof entry.translation === 'string' &&
      !FAILED_TRANSLATIONS.has(entry.translation.trim()) &&
      entry.lastUsedAt >= cutoff
    );
  } catch {
    return [];
  }
}

function writeEntries(entries: CachedTranslation[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_ENTRIES)));
  } catch {
    // Translation still works if storage is unavailable or full.
  }
}

export function getCachedTranslation(
  provider: TranslationProvider,
  targetLanguage: TranslationLanguage,
  text: string,
  apiKey = '',
  model = '',
): string | null {
  const cacheKey = createCacheKey(provider, targetLanguage, text, apiKey, model);
  const entries = readEntries();
  const entry = entries.find((candidate) => candidate.cacheKey === cacheKey);
  if (!entry) {
    writeEntries(entries);
    return null;
  }

  entry.lastUsedAt = Date.now();
  writeEntries([
    entry,
    ...entries.filter((candidate) => candidate.cacheKey !== cacheKey),
  ]);
  return entry.translation;
}

export function saveCachedTranslation(
  provider: TranslationProvider,
  targetLanguage: TranslationLanguage,
  text: string,
  translation: string,
  apiKey = '',
  model = '',
): void {
  const now = Date.now();
  const cacheKey = createCacheKey(provider, targetLanguage, text, apiKey, model);
  const entries = readEntries().filter((entry) => entry.cacheKey !== cacheKey);
  writeEntries([
    {
      cacheKey,
      provider,
      text: text.trim(),
      translation,
      createdAt: now,
      lastUsedAt: now,
    },
    ...entries,
  ]);
}
