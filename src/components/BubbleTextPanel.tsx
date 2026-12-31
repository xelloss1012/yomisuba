import React, { useEffect, useState } from 'react';
import { ArrowRightLeft, BookMarked, Check, Languages, Loader2, MessageSquareText, Pencil, RotateCw, Sparkles, X } from 'lucide-react';
import { useT } from '../i18n/LanguageContext';
import { splitIntoWords, TextPiece } from '../utils/textWords';
import { getPageWordCategory, PageWordCategory } from './PageGlossaryModal';

export type BubbleReadStatus = 'reading' | 'ready' | 'error';

interface Props {
  isOpen: boolean;
  /** The cut of the picture that was read. */
  image: string | null;
  status: BubbleReadStatus;
  text: string;
  error: string;
  /** What shows while the text is being read (who reads it). */
  readingMessage: string;
  /** Who read the text shown ("Read with OCR"). */
  readBy: string;
  /** Reading the same cut with the other reader (OCR or AI), when there is one. */
  alternative?: { label: string; onUse: () => void };
  /** Reading the cut again with the text taken the other way (OCR: horizontal instead of vertical). */
  directionAlternative?: { label: string; onUse: () => void };
  /** Where what is looked up is kept, when the person names it (a capture from another app). */
  savedIn?: SavedIn;
  onChangeText: (text: string) => void;
  /** A word, or the whole text, to look up and translate. */
  onLookup: (text: string) => void;
  onRetry: () => void;
  onClose: () => void;
}

const wordClasses: Record<PageWordCategory, string> = {
  noun: 'bg-sky-100 text-sky-950 dark:bg-sky-900/50 dark:text-sky-100',
  verb: 'bg-amber-100 text-amber-950 dark:bg-amber-900/50 dark:text-amber-100',
  adjective: 'bg-emerald-100 text-emerald-950 dark:bg-emerald-900/50 dark:text-emerald-100',
  particle: 'bg-violet-100 text-violet-950 dark:bg-violet-900/50 dark:text-violet-100',
  other: 'bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100',
};

/** Where what is looked up is kept (a capture's book), and changing it: a title typed or one used before. */
export interface SavedIn {
  title: string;
  titles: string[];
  onChange: (title: string) => void;
}

export const SavedInRow: React.FC<{ savedIn: SavedIn }> = ({ savedIn }) => {
  const t = useT();
  const [renaming, setRenaming] = useState<string | null>(null);
  return renaming === null ? (
    <div className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
      <BookMarked className="h-4 w-4 shrink-0 text-indigo-500" />
      <span className="min-w-0 flex-1 truncate">{t('capture.savedIn', { title: savedIn.title })}</span>
      <button
        type="button"
        onClick={() => setRenaming(savedIn.title)}
        className="shrink-0 rounded-full border border-zinc-300 px-2.5 py-1 font-semibold text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
      >
        {t('capture.change')}
      </button>
    </div>
  ) : (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        savedIn.onChange(renaming);
        setRenaming(null);
      }}
    >
      <input
        autoFocus
        value={renaming}
        onChange={(event) => setRenaming(event.target.value)}
        list="capture-titles"
        placeholder={t('capture.titlePlaceholder')}
        className="min-w-0 flex-1 rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
      />
      <datalist id="capture-titles">
        {savedIn.titles.map((title) => <option key={title} value={title} />)}
      </datalist>
      <button
        type="submit"
        className="shrink-0 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
      >
        {t('bubble.done')}
      </button>
    </form>
  );
};

/**
 * The text read from a speech bubble: the cut of the picture, the text (which can be corrected, since a
 * reading from a picture may be wrong) and its words, each one looked up with a tap.
 */
export const BubbleTextPanel: React.FC<Props> = ({
  isOpen,
  image,
  status,
  text,
  error,
  readingMessage,
  readBy,
  alternative,
  directionAlternative,
  savedIn,
  onChangeText,
  onLookup,
  onRetry,
  onClose,
}) => {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [pieces, setPieces] = useState<TextPiece[]>([]);

  useEffect(() => {
    if (!isOpen) setEditing(false);
  }, [isOpen]);

  useEffect(() => {
    if (status !== 'ready' || !text.trim()) {
      setPieces([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      splitIntoWords(text)
        .then((result) => { if (!cancelled) setPieces(result); })
        .catch(() => { if (!cancelled) setPieces([{ text }]); });
    }, editing ? 400 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [editing, status, text]);

  if (!isOpen) return null;

  return (
    <div
      // Barely dimmed and not blurred: the picture behind stays readable.
      className="fixed inset-0 z-[75] flex items-end justify-center bg-black/10 sm:items-center"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="bubble-text-title"
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900 sm:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div className="flex min-w-0 items-center gap-2">
            <MessageSquareText className="h-5 w-5 shrink-0 text-indigo-600 dark:text-indigo-400" />
            <h2 id="bubble-text-title" className="truncate text-base font-semibold text-zinc-900 dark:text-zinc-100">
              {t('bubble.title')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="tap-area rounded-full p-2 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            aria-label={t('nav.close')}
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
          {savedIn && <SavedInRow savedIn={savedIn} />}
          {image && (
            <img
              src={image}
              alt=""
              className="mx-auto max-h-48 max-w-full rounded-lg border border-zinc-200 object-contain dark:border-zinc-700"
            />
          )}

          {status === 'reading' && (
            <div className="flex items-center justify-center gap-2 py-4 text-sm text-zinc-600 dark:text-zinc-300">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
              <span>{readingMessage}</span>
            </div>
          )}

          {status === 'error' && (
            <div className="flex flex-col items-center gap-3 py-2 text-center">
              <p className="text-sm text-rose-700 dark:text-rose-300">{error}</p>
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={onRetry}
                  className="flex items-center gap-2 rounded-xl border border-zinc-300 px-3 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <RotateCw className="h-4 w-4" />
                  {t('bubble.retry')}
                </button>
                {alternative && (
                  <button
                    type="button"
                    onClick={alternative.onUse}
                    className="flex items-center gap-2 rounded-xl border border-indigo-300 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 dark:border-indigo-700 dark:text-indigo-300 dark:hover:bg-indigo-950/40"
                  >
                    <Sparkles className="h-4 w-4" />
                    {alternative.label}
                  </button>
                )}
                {directionAlternative && (
                  <button
                    type="button"
                    onClick={directionAlternative.onUse}
                    className="flex items-center gap-2 rounded-xl border border-zinc-300 px-3 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <ArrowRightLeft className="h-4 w-4" />
                    {directionAlternative.label}
                  </button>
                )}
              </div>
            </div>
          )}

          {status === 'ready' && (
            <>
              {editing ? (
                <textarea
                  value={text}
                  onChange={(event) => onChangeText(event.target.value)}
                  rows={3}
                  lang="ja"
                  className="w-full resize-y rounded-xl border border-zinc-300 bg-white p-3 text-lg leading-relaxed text-zinc-900 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              ) : (
                <div lang="ja" className="flex flex-wrap items-baseline gap-y-1.5 text-xl leading-relaxed text-zinc-900 dark:text-zinc-100">
                  {pieces.length === 0 && <span>{text}</span>}
                  {pieces.map((piece, index) => (piece.token ? (
                    <button
                      key={index}
                      type="button"
                      onClick={() => onLookup(piece.text)}
                      className={`mx-px rounded px-1 transition-opacity hover:opacity-80 ${wordClasses[getPageWordCategory(piece.token)]}`}
                    >
                      {piece.text}
                    </button>
                  ) : (
                    piece.text.includes('\n')
                      ? <span key={index} className="basis-full" />
                      : <span key={index}>{piece.text}</span>
                  )))}
                </div>
              )}
              {!editing && pieces.length > 0 && (
                <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('bubble.wordsHint')}</p>
              )}
              {(readBy || alternative || directionAlternative) && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                  <span>{readBy}</span>
                  {directionAlternative && (
                    <button
                      type="button"
                      onClick={directionAlternative.onUse}
                      className="flex items-center gap-1.5 rounded-full border border-zinc-300 px-3 py-1.5 font-semibold text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <ArrowRightLeft className="h-3.5 w-3.5" />
                      {directionAlternative.label}
                    </button>
                  )}
                  {alternative && (
                    <button
                      type="button"
                      onClick={alternative.onUse}
                      className="flex items-center gap-1.5 rounded-full border border-indigo-300 px-3 py-1.5 font-semibold text-indigo-700 hover:bg-indigo-50 dark:border-indigo-700 dark:text-indigo-300 dark:hover:bg-indigo-950/40"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {alternative.label}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {status === 'ready' && (
          <footer className="flex gap-2 border-t border-zinc-200 px-4 py-3 dark:border-zinc-800">
            <button
              type="button"
              onClick={() => setEditing((value) => !value)}
              className="flex min-h-10 items-center justify-center gap-2 rounded-xl border border-zinc-300 px-3 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              {editing ? <Check className="h-4 w-4" /> : <Pencil className="h-4 w-4" />}
              {editing ? t('bubble.done') : t('bubble.edit')}
            </button>
            <button
              type="button"
              onClick={() => onLookup(text.trim())}
              disabled={!text.trim()}
              className="flex min-h-10 flex-1 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Languages className="h-4 w-4" />
              {t('bubble.translate')}
            </button>
          </footer>
        )}
      </section>
    </div>
  );
};
