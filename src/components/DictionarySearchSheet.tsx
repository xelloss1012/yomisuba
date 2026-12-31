import React, { useEffect, useState } from 'react';
import { BookA, Search, X } from 'lucide-react';
import { useT } from '../i18n/LanguageContext';

interface Props {
  isOpen: boolean;
  /** The word or text to look up and translate, as a selection is. */
  onSearch: (text: string) => void;
  onClose: () => void;
  /** Shown above the field: where what is looked up is kept, when the person names it. */
  children?: React.ReactNode;
}

/**
 * The dictionary without selecting anything: a word typed (or pasted) is looked up and translated in the
 * same panel as a selection. For pictures (comics, other apps), where there is no text to select.
 */
export const DictionarySearchSheet: React.FC<Props> = ({ isOpen, onSearch, onClose, children }) => {
  const t = useT();
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!isOpen) setQuery('');
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div
      // Barely dimmed and not blurred: the picture behind (the word looked up) stays readable.
      className="fixed inset-0 z-[75] flex items-end justify-center bg-black/10 sm:items-center"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="dictionary-search-title"
        className="w-full max-w-lg overflow-hidden rounded-t-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900 sm:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div className="flex min-w-0 items-center gap-2">
            <BookA className="h-5 w-5 shrink-0 text-indigo-600 dark:text-indigo-400" />
            <h2 id="dictionary-search-title" className="truncate text-base font-semibold text-zinc-900 dark:text-zinc-100">
              {t('dictionarySearch.title')}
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
        <div className="flex flex-col gap-3 px-4 py-3">
          {children}
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const text = query.trim();
              if (text) onSearch(text);
            }}
          >
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              lang="ja"
              placeholder={t('dictionarySearch.placeholder')}
              className="min-w-0 flex-1 rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-base text-zinc-900 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
            <button
              type="submit"
              disabled={!query.trim()}
              className="flex shrink-0 items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Search className="h-4 w-4" />
              {t('dictionarySearch.search')}
            </button>
          </form>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{t('dictionarySearch.hint')}</p>
        </div>
      </section>
    </div>
  );
};
