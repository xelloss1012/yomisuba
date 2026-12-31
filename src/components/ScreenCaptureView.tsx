import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import type { AiProvider, ImageTextReader, ReaderSettingsState } from '../types/epub';
import { useT } from '../i18n/LanguageContext';
import { AI_PROVIDER_LABELS } from '../utils/aiTranslation';
import { imageTextReaderOf, readCropText, visionProviderOf } from '../utils/cropReading';
import type { TextDirection } from '../utils/imageOcr';
import { recordFrequentQuery, readFrequentQueries } from '../utils/frequentQueries';
import { captureShown, ScreenCapture, setCaptureViewOpen } from '../utils/screenReader';
import { captureBookKey, captureTitles, currentCaptureTitle, DEFAULT_CAPTURE_TITLE, setCaptureTitle } from '../utils/captureCollections';
import {
  DictionaryHistoryData,
  readTranslationHistory,
  saveTranslationHistoryEntry,
  TranslationHistoryKind,
} from '../utils/translationHistory';
import {
  isTranslationFavorite,
  readTranslationFavorites,
  toggleTranslationFavorite,
  TranslationFavorite,
  TranslationFavoriteCandidate,
} from '../utils/translationFavorites';
import { BubbleReadStatus, BubbleTextPanel, SavedInRow } from './BubbleTextPanel';
import { DictionarySearchSheet } from './DictionarySearchSheet';
import { TranslationModal } from './TranslationModal';

interface Props {
  capture: ScreenCapture;
  settings: ReaderSettingsState;
  onClose: () => void;
}

/**
 * A part of another app's screen, read: shown over the screen it was taken from (so that it looks laid
 * over that app), with its text, its words to look up and its translation, as a bubble of a book is.
 */
export const ScreenCaptureView: React.FC<Props> = ({ capture, settings, onClose }) => {
  const t = useT();
  const visionProvider = visionProviderOf(settings.aiApiKeys);
  const configuredAiProviders = useMemo(
    () => (['gemini', 'openai', 'deepseek', 'openrouter'] as AiProvider[]).filter((provider) => Boolean(settings.aiApiKeys[provider]?.trim())),
    [settings.aiApiKeys],
  );
  const [reading, setReading] = useState<{ status: BubbleReadStatus; text: string; error: string; reader: ImageTextReader; vertical?: boolean }>(
    { status: 'reading', text: '', error: '', reader: imageTextReaderOf(settings) },
  );
  // Kept by reader and, for OCR, by the way it was told the text runs.
  const results = useRef<Record<string, { text: string; error: string; vertical?: boolean }>>({});
  const request = useRef(0);
  const [lookup, setLookup] = useState<string | null>(null);
  const [searchToken, setSearchToken] = useState(0);

  // What is looked up is kept under the title the person gives (the book they read in the other app).
  const [title, setTitle] = useState(currentCaptureTitle);
  const bookKey = captureBookKey(title);
  const historyKey = `${bookKey}_translation_history`;
  const favoritesKey = `${bookKey}_translation_favorites`;
  const frequentKey = `${bookKey}_frequent_queries`;
  const history = useRef(readTranslationHistory(historyKey));
  const frequent = useRef(readFrequentQueries(frequentKey));
  const [favorites, setFavorites] = useState<TranslationFavorite[]>(() => readTranslationFavorites(favoritesKey));
  const favoritesRef = useRef(favorites);
  // Another title: its own history, searches and favorites.
  const loadedKey = useRef(bookKey);
  useEffect(() => {
    if (loadedKey.current === bookKey) return;
    loadedKey.current = bookKey;
    history.current = readTranslationHistory(historyKey);
    frequent.current = readFrequentQueries(frequentKey);
    const stored = readTranslationFavorites(favoritesKey);
    favoritesRef.current = stored;
    setFavorites(stored);
  }, [bookKey, favoritesKey, frequentKey, historyKey]);

  const read = useCallback(async (reader: ImageTextReader, direction: TextDirection = 'auto') => {
    const crop = capture.crop;
    if (!crop) return;
    const id = request.current + 1;
    request.current = id;
    const cacheKey = reader === 'ocr' ? `ocr:${direction}` : reader;
    const known = results.current[cacheKey];
    if (known) {
      setReading({ status: known.text ? 'ready' : 'error', ...known, reader });
      return;
    }
    setReading({ status: 'reading', text: '', error: '', reader });
    let result: { text: string; error: string; vertical?: boolean };
    try {
      const { text, vertical } = await readCropText(crop, reader, settings, direction);
      result = { text, error: text ? '' : t('bubble.noText'), vertical };
      results.current[cacheKey] = result;
    } catch (error) {
      result = { text: '', error: t('bubble.error', { message: error instanceof Error ? error.message : String(error) }) };
    }
    if (id === request.current) setReading({ status: result.text ? 'ready' : 'error', ...result, reader });
  }, [capture.crop, settings, t]);

  // A new capture: read from the start (a search has nothing to read).
  useEffect(() => {
    results.current = {};
    setLookup(null);
    if (capture.crop) void read(imageTextReaderOf(settings));
    // Only a new capture reads again; a change of settings meanwhile does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capture]);

  // The back gesture: the dictionary first, then the capture (back to the other app).
  const lookupRef = useRef(lookup);
  lookupRef.current = lookup;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    setCaptureViewOpen(true);
    let removeListener: (() => Promise<void>) | undefined;
    let cancelled = false;
    void CapacitorApp.addListener('backButton', () => {
      if (lookupRef.current !== null) setLookup(null);
      else onCloseRef.current();
    }).then((listener) => {
      if (cancelled) void listener.remove();
      else removeListener = listener.remove;
    });
    return () => {
      cancelled = true;
      setCaptureViewOpen(false);
      if (removeListener) void removeListener();
    };
  }, []);

  const other: ImageTextReader | null = reading.reader === 'ocr' ? (visionProvider ? 'ai' : null) : 'ocr';
  const readerName = (reader: ImageTextReader) =>
    reader === 'ai' && visionProvider ? AI_PROVIDER_LABELS[visionProvider] : t('bubble.ocrName');

  const lookUp = (text: string) => {
    if (!text.trim()) return;
    setSearchToken((token) => token + 1);
    setLookup(text);
  };

  const saveHistory = (
    kind: TranslationHistoryKind,
    query: string,
    response: string,
    provider?: AiProvider,
    data?: DictionaryHistoryData,
    hasFullMatch?: boolean,
  ) => {
    const context = reading.text.includes(query) ? reading.text : undefined;
    history.current = saveTranslationHistoryEntry(
      historyKey,
      history.current,
      {
        kind,
        query,
        response,
        ...(kind === 'ai' && provider ? { provider } : {}),
        ...(data ? { data } : {}),
        ...(context ? { context } : {}),
      },
      hasFullMatch,
    );
  };

  // One search counts once, however many times the dictionary reports it.
  const recordedSearches = useRef(new Set<string>());
  const recordQuery = (query: string, token: string | number) => {
    if (recordedSearches.current.has(String(token))) return;
    recordedSearches.current.add(String(token));
    frequent.current = recordFrequentQuery(frequentKey, frequent.current, query, reading.text || undefined);
  };

  const toggleFavorite = (candidate: TranslationFavoriteCandidate) => {
    const next = toggleTranslationFavorite(
      favoritesKey,
      favoritesRef.current,
      isTranslationFavorite(favoritesRef.current, candidate)
        ? candidate
        : { ...candidate, context: candidate.context ?? (reading.text || undefined) },
    );
    favoritesRef.current = next;
    setFavorites(next);
  };

  return (
    <div className="fixed inset-0 z-[70] bg-black" data-capture-view>
      {/* The screen it was taken from, so that the reading looks laid over that app. */}
      <img
        src={capture.screen}
        alt=""
        className="absolute inset-0 h-full w-full object-fill"
        // Painted: the copy Android showed while switching to Yomisuba can go.
        onLoad={() => window.requestAnimationFrame(() => { void captureShown(); })}
      />
      {/* The dictionary's button: a word typed is looked up over the other app's screen. */}
      <DictionarySearchSheet isOpen={!capture.crop} onSearch={lookUp} onClose={onClose}>
        <SavedInRow savedIn={{ title, titles: captureTitles(), onChange: (next) => setTitle(setCaptureTitle(next)) }} />
      </DictionarySearchSheet>
      {capture.crop && (
      <BubbleTextPanel
        isOpen
        image={capture.crop.dataUrl}
        status={reading.status}
        text={reading.text}
        error={reading.error}
        readingMessage={reading.reader === 'ocr' || !visionProvider
          ? t('bubble.readingOcr')
          : t('bubble.reading', { provider: AI_PROVIDER_LABELS[visionProvider] })}
        readBy={reading.status === 'reading' ? '' : t('bubble.readBy', { reader: readerName(reading.reader) })}
        directionAlternative={reading.reader === 'ocr' && reading.vertical !== undefined && reading.status !== 'reading'
          ? {
            label: reading.vertical ? t('bubble.readHorizontal') : t('bubble.readVertical'),
            onUse: () => { void read('ocr', reading.vertical ? 'horizontal' : 'vertical'); },
          }
          : undefined}
        alternative={other && reading.status !== 'reading'
          ? { label: t('bubble.tryWith', { reader: readerName(other) }), onUse: () => { void read(other); } }
          : undefined}
        savedIn={{ title, titles: captureTitles(), onChange: (next) => setTitle(setCaptureTitle(next)) }}
        onChangeText={(text) => setReading((current) => ({ ...current, text }))}
        onLookup={lookUp}
        onRetry={() => { results.current = {}; void read(reading.reader); }}
        onClose={onClose}
      />
      )}
      <TranslationModal
        isOpen={lookup !== null}
        onClose={() => setLookup(null)}
        selectedText={lookup ?? ''}
        openRouterModel={settings.openRouterModel}
        availableAiProviders={configuredAiProviders}
        aiApiKeys={settings.aiApiKeys}
        favorites={favorites}
        frequentSearchToken={searchToken}
        onSaveHistory={saveHistory}
        onRecordFrequentQuery={recordQuery}
        onToggleFavorite={toggleFavorite}
        clearBackdrop
        bookContext={{
          title: title !== DEFAULT_CAPTURE_TITLE ? title : undefined,
          sentence: reading.text || undefined,
        }}
      />
    </div>
  );
};
