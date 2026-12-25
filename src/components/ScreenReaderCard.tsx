import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, ScanText } from 'lucide-react';
import { useT } from '../i18n/LanguageContext';
import { clearLastBookId } from '../utils/recentBooks';
import {
  rememberScreenReaderLabels,
  requestOverlayPermission,
  screenReaderAvailable,
  screenReaderStatus,
  ScreenReaderStatus,
  startScreenReader,
  stopScreenReader,
} from '../utils/screenReader';

/**
 * Turning on the floating button that reads other apps (Kindle, manga apps): Android first lets Yomisuba
 * show it over them, then asks, each time it is turned on, to let Yomisuba take the screen.
 */
export const ScreenReaderCard: React.FC = () => {
  const t = useT();
  const [status, setStatus] = useState<ScreenReaderStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const labels = useCallback(() => ({
    hint: t('bubble.hint'),
    cancel: t('bubble.cancel'),
    notificationTitle: t('screenReader.notificationTitle'),
    notificationText: t('screenReader.notificationText'),
    stop: t('screenReader.stop'),
  }), [t]);

  const refresh = useCallback(() => {
    void screenReaderStatus().then(setStatus).catch(() => setStatus(null));
  }, []);

  useEffect(() => {
    if (!screenReaderAvailable()) return undefined;
    refresh();
    // For the quick settings tile, which turns the button on without the app.
    void rememberScreenReaderLabels(labels());
    // Back from Android's settings, where the permission is given.
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [labels, refresh]);

  if (!screenReaderAvailable() || !status) return null;

  const toggle = async () => {
    setBusy(true);
    setError('');
    try {
      if (status.running) {
        setStatus(await stopScreenReader());
      } else {
        const started = await startScreenReader(labels());
        setStatus(started);
        // Reading goes on in another app: the last book is not reopened when Yomisuba starts.
        if (started.running) clearLastBookId();
      }
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      setError(/denied/i.test(message) ? t('screenReader.denied') : t('screenReader.error', { message }));
      refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-4 rounded-xl border border-zinc-200 bg-white/70 px-3 py-3 dark:border-zinc-800 dark:bg-zinc-900/60">
      <div className="flex items-start gap-3">
        <ScanText className="mt-0.5 h-5 w-5 shrink-0 text-indigo-600 dark:text-indigo-400" />
        <div className="min-w-0 flex-1">
          <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">{t('screenReader.title')}</h3>
          <p className="mt-0.5 text-[11px] text-zinc-600 dark:text-zinc-400">
            {status.overlayAllowed ? t('screenReader.hint') : t('screenReader.allowHint')}
          </p>
        </div>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          if (!status.overlayAllowed) void requestOverlayPermission();
          else void toggle();
        }}
        className={`mt-3 flex min-h-10 w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-60 ${
          status.running
            ? 'border border-zinc-300 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800'
            : 'bg-indigo-600 text-white hover:bg-indigo-500'
        }`}
      >
        {busy && <Loader2 className="h-4 w-4 animate-spin" />}
        {!status.overlayAllowed
          ? t('screenReader.allow')
          : status.running ? t('screenReader.stop') : t('screenReader.start')}
      </button>
      {error && <p className="mt-2 text-[11px] text-rose-700 dark:text-rose-300">{error}</p>}
    </section>
  );
};
