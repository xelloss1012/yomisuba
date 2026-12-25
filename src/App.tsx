import React, { useState, useEffect } from 'react';
import { Capacitor } from '@capacitor/core';
import { ParsedEpub, ReaderSettingsState } from './types/epub';
import { extractEpubCoverBlob, parseEpub } from './utils/epubParser';
import { FileDropZone } from './components/FileDropZone';
import { EpubReader } from './components/EpubReader';
import { LanguageProvider } from './i18n/LanguageContext';
import { AVAILABLE_LANGUAGES, setActiveLanguage, t } from './utils/i18n';
import { SharedPayload, sharedToBook, watchSharedContent, checkPendingShared } from './utils/sharedContent';
import { setReaderAutoRotate } from './utils/readerOrientation';
import { getUpdateInstallState } from './utils/appUpdater';
import { createBookId, deleteRecentBook, getLastBookId, getRecentBook, isRecentBookSaved, listRecentBooks, loadRecentBook, MAX_SHELF_BOOKS, migrateBooksToNativeStorage, RecentBook, requestPersistentStorage, saveRecentBook, setLastBookId } from './utils/recentBooks';
import {
  deleteGoogleDriveBook,
  downloadGoogleDriveBook,
  findGoogleDriveBookForRecentBook,
  getGoogleDriveSettingsDate,
  GoogleDriveBook,
  GoogleDriveSession,
  googleDriveConfigured,
  listGoogleDriveBooks,
  loadGoogleDriveBookCover,
  createCoverThumbnailDataUrl,
  updateGoogleDriveBookCover,
  ReaderBookBackup,
  applyGoogleDriveReaderData,
  getPendingGoogleDriveReaderData,
  claimGoogleDriveWriter,
  clearPendingGoogleDriveReaderDataQueue,
  DriveWriter,
  getGoogleDriveLastWriter,
  getGoogleDriveReadingPosition,
  getGoogleDriveStudyProgress,
  saveGoogleDriveStudyProgress,
  removePendingGoogleDriveReaderData,
  bookFolderName,
  DriveStudyBook,
  listGoogleDriveStudyBooks,
  restoreGoogleDriveReaderData,
  restoreGoogleDriveSession,
  restoreGoogleDriveSettings,
  refreshGoogleDriveSession,
  renewGoogleDriveSession,
  onGoogleDriveSessionRenewed,
  queueGoogleDriveReaderData,
  syncPendingGoogleDriveReaderData,
  saveGoogleDriveReaderData,
  saveGoogleDriveSettings,
  signInToGoogleDrive,
  signOutGoogleDrive,
  uploadGoogleDriveBook,
} from './utils/googleDriveBackup';
import { getGoogleDriveAuthDiagnostics } from './utils/googleDriveDiagnostics';
import { writeClipboardText } from './utils/readerClipboard';
import { BookPosition, comparePositions, describeDevice, getDeviceId, latestPaginationCounts } from './utils/driveDevice';
import { DriveConflict, DriveConflictModal } from './components/DriveConflictModal';
import { DeleteBookChoice, DeleteBookModal, DeleteBookRequest } from './components/DeleteBookModal';
import { Loader2 } from 'lucide-react';
import { bookNeedsPull, markAllBooksToPull, markBookPulled } from './utils/driveBooksToPull';
import { returnToCapturedApp, ScreenCapture, screenCapturePending, watchScreenCaptures } from './utils/screenReader';
import { ScreenCaptureView } from './components/ScreenCaptureView';
import { bookDataKeys, bookKeyOf, listStoredBooks } from './utils/studyData';
import { mergeProgress, readStudyProgress, STUDY_PROGRESS_EVENT, writeStudyProgress } from './utils/studyProgress';
import type { DriveStudyState } from './components/StudyDashboard';

const SETTINGS_STORAGE_KEY = 'yomisuba_settings_v1';

const DEFAULT_SETTINGS: ReaderSettingsState = {
  writingMode: 'vertical-rl',
  progressionDirection: 'rtl',
  fontSize: 18,
  lineHeight: 1.9,
  fontFamily: 'mincho',
  showFurigana: true,
  autoAnalyzePage: false,
  autoRotate: false,
  theme: 'paper',
  autoNightMode: false,
  letterSpacing: 0.05,
  aiApiKeys: {},
  openRouterModel: 'openrouter/free',
  paginationMode: 'device',
  language: 'es',
};

// A device that had never been used: nothing of its own can be lost by loading what Drive has.
const FRESH_DEVICE = (() => {
  try {
    return !localStorage.getItem(SETTINGS_STORAGE_KEY);
  } catch {
    return false;
  }
})();

// How often, at most, saving checks whether another device has written to Drive in between.
const WRITER_CHECK_INTERVAL_MS = 2 * 60 * 1000;
// The state of study is copied to Drive this long after its last change.
const STUDY_UPLOAD_DELAY_MS = 3_000;

const isNightTime = () => {
  const hour = new Date().getHours();
  return hour >= 20 || hour < 8;
};

// The offline notice in any language, so it is cleared once the connection is back.
const OFFLINE_MESSAGES = AVAILABLE_LANGUAGES.map(({ code }) => t('sync.offline', code));

export const App: React.FC = () => {
  const [currentEpub, setCurrentEpub] = useState<ParsedEpub | null>(null);
  const [currentBookId, setCurrentBookId] = useState<string | null>(null);
  const openBookRequestIdRef = React.useRef(0);
  const isOpeningSharedRef = React.useRef(false);
  // Nothing is loaded from or saved to Drive automatically until it is settled whose data Drive keeps:
  // this device's, or what another device saved (the person is asked).
  const driveDecidedRef = React.useRef(false);
  const driveDecisionRef = React.useRef<Promise<void> | null>(null);
  const lastWriterCheckRef = React.useRef(0);
  const [driveConflict, setDriveConflict] = useState<DriveConflict | null>(null);
  const driveConflictAnswerRef = React.useRef<((choice: 'load' | 'keep') => void) | null>(null);
  const [deleteRequest, setDeleteRequest] = useState<DeleteBookRequest | null>(null);
  // A search to make as soon as the book opens: "see it in the book" from the vocabulary panel.
  const [initialSearch, setInitialSearch] = useState<string | null>(null);
  const deleteAnswerRef = React.useRef<((choice: DeleteBookChoice | null) => void) | null>(null);
  // The reading data in Drive of books this device does not have, for the vocabulary panel; read on request.
  const [driveStudy, setDriveStudy] = useState<DriveStudyState>({ status: 'idle', books: [] });
  const currentEpubRef = React.useRef<ParsedEpub | null>(null);
  const currentBookIdRef = React.useRef<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  /** What opening a book is waiting for, shown on the home screen so that a slow start does not look stuck. */
  const [openingStep, setOpeningStep] = useState<'reading' | 'drive' | 'saving' | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [isGoogleDriveSignInPending, setIsGoogleDriveSignInPending] = useState(false);
  const [recentBooks, setRecentBooks] = useState<RecentBook[]>([]);
  const [googleDriveSession, setGoogleDriveSession] = useState<GoogleDriveSession | null>(null);
  const googleDriveSessionRef = React.useRef<GoogleDriveSession | null>(null);
  const [googleDriveSettingsDate, setGoogleDriveSettingsDate] = useState<string | null>(null);
  const [googleDriveBooks, setGoogleDriveBooks] = useState<GoogleDriveBook[]>([]);
  const recentBooksRef = React.useRef<RecentBook[]>([]);
  const cloudCoverAttemptsRef = React.useRef<Set<string>>(new Set());
  const [isDriveBusy, setIsDriveBusy] = useState(false);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const settingsRevisionRef = React.useRef(0);
  const [driveSettingsReady, setDriveSettingsReady] = useState(false);
  const driveSessionRefreshPromiseRef = React.useRef<Promise<void> | null>(null);
  googleDriveSessionRef.current = googleDriveSession;
  recentBooksRef.current = recentBooks;
  currentEpubRef.current = currentEpub;
  currentBookIdRef.current = currentBookId;

  const [settings, setSettings] = useState<ReaderSettingsState>(() => {
    try {
      const saved = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (saved) return { ...DEFAULT_SETTINGS, ...JSON.parse(saved) };
    } catch {
      // ignore
    }
    return DEFAULT_SETTINGS;
  });
  const settingsRef = React.useRef(settings);
  settingsRef.current = settings;
  const [nightTime, setNightTime] = useState(isNightTime);
  // Errors thrown by the utilities are written in this language.
  setActiveLanguage(settings.language);
  const effectiveSettings = settings.autoNightMode && nightTime
    ? { ...settings, theme: 'dark' as const }
    : settings;

  // Save settings changes to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // ignore
    }
  }, [settings]);

  useEffect(() => {
    if (Capacitor.getPlatform() !== 'android') return;
    void setReaderAutoRotate(settings.autoRotate).catch((error: unknown) => {
      setErrorMessage(t('sync.orientationError', settings.language, { message: error instanceof Error ? error.message : String(error) }));
    });
  }, [settings.autoRotate]);

  useEffect(() => {
    if (!googleDriveSession || !driveSettingsReady || settingsRevision === 0 || !isOnline) return;
    const timer = window.setTimeout(() => {
      setIsDriveBusy(true);
      void checkDriveWriter(googleDriveSession)
        .then((stillWriter) => (stillWriter ? saveGoogleDriveSettings(googleDriveSession.accessToken, settings) : null))
        .then((date) => {
          if (date === null) return;
          setGoogleDriveSettingsDate(date);
          setSyncError(null);
        })
        .catch((error: unknown) => {
          setSyncError(t('sync.saveSettingsError', settings.language, { message: error instanceof Error ? error.message : String(error) }));
        })
        .finally(() => {
          setIsDriveBusy(false);
        });
    }, 900);
    return () => window.clearTimeout(timer);
  }, [googleDriveSession, driveSettingsReady, settings, settingsRevision, isOnline]);

  useEffect(() => {
    if (effectiveSettings.theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [effectiveSettings.theme]);

  useEffect(() => {
    const updateNightTime = () => setNightTime(isNightTime());
    const intervalId = window.setInterval(updateNightTime, 60_000);
    document.addEventListener('visibilitychange', updateNightTime);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', updateNightTime);
    };
  }, []);

  useEffect(() => {
    const updateOnlineStatus = () => setIsOnline(navigator.onLine);
    window.addEventListener('online', updateOnlineStatus);
    window.addEventListener('offline', updateOnlineStatus);
    return () => {
      window.removeEventListener('online', updateOnlineStatus);
      window.removeEventListener('offline', updateOnlineStatus);
    };
  }, []);

  useEffect(() => {
    if (!isOnline && googleDriveSession) {
      setSyncError(t('sync.offline', settings.language));
    } else if (isOnline && syncError && OFFLINE_MESSAGES.includes(syncError)) {
      setSyncError(null);
    }
  }, [isOnline, googleDriveSession, syncError, settings.language]);

  const thisDevice = (): DriveWriter => ({
    deviceId: getDeviceId(),
    deviceName: describeDevice(navigator.userAgent),
    savedAt: new Date().toISOString(),
  });

  /** Asks whether what another device saved replaces this device's data, saying where the book being read would go. */
  const askDriveConflict = async (session: GoogleDriveSession, writer: DriveWriter | null): Promise<'load' | 'keep'> => {
    let book: DriveConflict['book'];
    try {
      const epub = currentEpubRef.current;
      const lastBookId = getLastBookId();
      const last = lastBookId ? recentBooksRef.current.find((item) => item.id === lastBookId) : undefined;
      const identity = epub
        ? { title: epub.metadata.title, creator: epub.metadata.creator }
        : last ? { title: last.title, creator: last.creator } : null;
      if (identity) {
        const bookKey = `yomisuba_book_${encodeURIComponent(`${identity.title}|${identity.creator}`)}`;
        const remote = await getGoogleDriveReadingPosition(session.accessToken, { bookKey, ...identity });
        let local: BookPosition | null = null;
        try {
          const stored: unknown = JSON.parse(localStorage.getItem(`${bookKey}_position`) || 'null');
          if (stored && typeof stored === 'object' && typeof (stored as BookPosition).spineIndex === 'number'
            && typeof (stored as BookPosition).page === 'number') local = stored as BookPosition;
        } catch {
          // Without a position here the question only says where Drive's is.
        }
        let printedPages = remote?.printedPages;
        try {
          const storedPrinted = Number(localStorage.getItem(`${bookKey}_printed_pages`));
          if (storedPrinted > 0) printedPages = storedPrinted;
        } catch {
          // Drive's count of printed pages, if any, is used.
        }
        let localCounts: number[] | undefined;
        try {
          localCounts = latestPaginationCounts(localStorage.getItem(`${bookKey}_pagination`));
        } catch {
          // Pages are then counted with Drive's layout.
        }
        if (remote || local) {
          book = {
            title: identity.title,
            comparison: comparePositions({
              local,
              localCounts,
              remote: remote?.position ?? null,
              remoteCounts: remote?.chapterPageCounts,
              printedPages,
            }),
          };
        }
      }
    } catch {
      // The question still makes sense without the page.
    }
    return new Promise((resolve) => {
      driveConflictAnswerRef.current = resolve;
      setDriveConflict({
        deviceName: writer?.deviceName ?? null,
        savedAt: writer?.savedAt ?? null,
        paginationMode: settingsRef.current.paginationMode,
        book,
      });
    });
  };

  const answerDriveConflict = (choice: 'load' | 'keep') => {
    setDriveConflict(null);
    const answer = driveConflictAnswerRef.current;
    driveConflictAnswerRef.current = null;
    answer?.(choice);
  };

  /**
   * Whose data Drive keeps. When this device wrote last, Drive holds nothing newer than what it keeps
   * itself, so nothing is taken from Drive ('same'). A device that has nothing yet loads it; after another
   * device (or an older version that did not say which) the person decides.
   */
  const decideDriveSync = async (
    session: GoogleDriveSession,
    writer: DriveWriter | null,
    driveHasData: boolean,
  ): Promise<'load' | 'keep' | 'same'> => {
    if (writer?.deviceId === getDeviceId()) return 'same';
    if (!writer && (FRESH_DEVICE || !driveHasData)) return 'load';
    return askDriveConflict(session, writer);
  };

  /** Opens again the book being read, so that it shows the data just taken from Drive. */
  const reopenCurrentBook = async () => {
    const id = currentBookIdRef.current;
    if (!id) return;
    const book = await getRecentBook(id);
    if (book) await openBookRef.current(book.blob, book.id, book.name, true);
  };

  const loadDriveData = async (session: GoogleDriveSession, restoreSettings = true): Promise<void> => {
    setIsDriveBusy(true);
    try {
      const [settingsDateResult, booksResult, writerResult] = await Promise.allSettled([
        getGoogleDriveSettingsDate(session.accessToken),
        listGoogleDriveBooks(session.accessToken),
        getGoogleDriveLastWriter(session.accessToken),
      ]);

      if (settingsDateResult.status === 'fulfilled') {
        setGoogleDriveSettingsDate(settingsDateResult.value);
      }
      if (booksResult.status === 'fulfilled') {
        setGoogleDriveBooks(booksResult.value);
      }

      const writer = writerResult.status === 'fulfilled' ? writerResult.value : null;
      // Another device has written since this one settled it: ask again before loading or saving anything.
      const anotherWriter = Boolean(writer && writer.deviceId !== getDeviceId());
      const mustDecide = restoreSettings || !driveDecidedRef.current || anotherWriter;
      if (mustDecide && settingsDateResult.status === 'fulfilled' && writerResult.status === 'fulfilled') {
        if (driveDecisionRef.current) {
          await driveDecisionRef.current;
        } else {
          const settingsDate = settingsDateResult.value;
          const decision = (async () => {
            driveDecidedRef.current = false;
            setDriveSettingsReady(false);
            const choice = await decideDriveSync(session, writer, Boolean(settingsDate));
            let settingsLoaded = choice !== 'load' || !settingsDate;
            if (choice === 'load') {
              // Every book takes the other device's reading data when it next opens here.
              markAllBooksToPull();
              clearPendingGoogleDriveReaderDataQueue();
              if (settingsDate) {
                try {
                  const restored = await restoreGoogleDriveSettings(session.accessToken);
                  // The direction of the text comes from the book being read, not from the other device.
                  setSettings((current) => ({
                    ...DEFAULT_SETTINGS,
                    ...restored,
                    ...(currentEpubRef.current
                      ? { writingMode: current.writingMode, progressionDirection: current.progressionDirection }
                      : {}),
                  }));
                  settingsLoaded = true;
                } catch (error) {
                  if (navigator.onLine) {
                    setSyncError(t('sync.restoreSettingsError', settingsRef.current.language, { message: error instanceof Error ? error.message : String(error) }));
                  }
                }
              }
            }
            // Undecided, nothing is loaded and nothing is saved: the next attempt asks again.
            if (!settingsLoaded) return;
            try {
              await claimGoogleDriveWriter(session.accessToken, thisDevice());
            } catch {
              // Saving still works; the next check simply finds no claim of this device.
            }
            lastWriterCheckRef.current = Date.now();
            await syncStudyProgress(session, choice === 'keep' ? 'keep' : 'load');
            if (choice === 'load') {
              await reopenCurrentBook();
              // What the closed reader left queued is older than what was just loaded.
              clearPendingGoogleDriveReaderDataQueue();
            }
            driveDecidedRef.current = true;
            setDriveSettingsReady(true);
            // Saves the settings now in use, so that Drive holds this device's after "keep".
            settingsRevisionRef.current += 1;
            setSettingsRevision(settingsRevisionRef.current);
            if (choice !== 'load') {
              void syncPendingGoogleDriveReaderData(session.accessToken).catch(() => undefined);
            }
          })();
          driveDecisionRef.current = decision;
          try {
            await decision;
          } finally {
            driveDecisionRef.current = null;
          }
        }
      }

      if (navigator.onLine) {
        const failures = [settingsDateResult, booksResult, writerResult].filter((result) => result.status === 'rejected');
        if (failures.length) {
          const reason = failures[0].status === 'rejected' ? failures[0].reason : null;
          setSyncError(t('sync.driveUnavailable', settingsRef.current.language, { message: reason instanceof Error ? reason.message : String(reason) }));
        } else {
          setSyncError(null);
        }
      }
    } finally {
      setIsDriveBusy(false);
    }
  };

  /**
   * Before saving: whether this device is still the one whose data Drive keeps. Checked at most every
   * few minutes; when another device has written meanwhile, the question comes up and nothing is saved.
   */
  const checkDriveWriter = async (session: GoogleDriveSession): Promise<boolean> => {
    if (!driveDecidedRef.current) return false;
    if (Date.now() - lastWriterCheckRef.current < WRITER_CHECK_INTERVAL_MS) return true;
    lastWriterCheckRef.current = Date.now();
    try {
      const writer = await getGoogleDriveLastWriter(session.accessToken);
      if (!writer || writer.deviceId === getDeviceId()) return true;
    } catch {
      return true;
    }
    driveDecidedRef.current = false;
    void loadDriveData(session, true);
    return false;
  };

  /**
   * The state of study of the vocabulary, once the device question is settled: "load" joins Drive's with
   * this device's word by word (the latest review of each word wins), "keep" leaves Drive's aside; either
   * way the result is what Drive keeps from then on.
   */
  const syncStudyProgress = async (session: GoogleDriveSession, choice: 'load' | 'keep') => {
    try {
      let progress = readStudyProgress();
      if (choice === 'load') {
        const remote = await getGoogleDriveStudyProgress(session.accessToken);
        if (remote) {
          progress = mergeProgress(progress, remote);
          writeStudyProgress(progress, false);
        }
      }
      await saveGoogleDriveStudyProgress(session.accessToken, progress);
    } catch {
      // The next change of the progress tries again.
    }
  };

  // Every change of the state of study is copied to Drive a few seconds later, as long as this device is
  // still the one whose data Drive keeps.
  useEffect(() => {
    let timer: number | undefined;
    const upload = () => {
      timer = undefined;
      const session = googleDriveSessionRef.current;
      if (!session || !navigator.onLine || !driveDecidedRef.current) return;
      void checkDriveWriter(session).then((stillWriter) => {
        if (stillWriter) return saveGoogleDriveStudyProgress(session.accessToken, readStudyProgress());
        return undefined;
      }).catch(() => undefined);
    };
    const onChange = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(upload, STUDY_UPLOAD_DELAY_MS);
    };
    window.addEventListener(STUDY_PROGRESS_EVENT, onChange);
    return () => {
      window.removeEventListener(STUDY_PROGRESS_EVENT, onChange);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        upload();
      }
    };
    // The handler reads everything it needs from refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Trying the sync again starts with a new access token (the failure is often an expired one): asked of
   * Google without showing anything, or, when Google needs the person, by choosing the account again,
   * without signing out first.
   */
  const handleRetrySync = () => {
    setSyncError(null);
    void (async () => {
      let session = await renewGoogleDriveSession();
      if (!session) {
        setIsGoogleDriveSignInPending(true);
        try {
          session = await signInToGoogleDrive();
        } catch (error) {
          setSyncError(error instanceof Error ? error.message : String(error));
          return;
        } finally {
          setIsGoogleDriveSignInPending(false);
        }
      }
      googleDriveSessionRef.current = session;
      setGoogleDriveSession(session);
      await loadDriveData(session);
    })().catch((error: unknown) => {
      setSyncError(error instanceof Error ? error.message : String(error));
    });
  };

  // An access renewed on its own (an expired token replaced in the middle of a task): the new one is used.
  useEffect(() => onGoogleDriveSessionRenewed((session) => {
    googleDriveSessionRef.current = session;
    setGoogleDriveSession(session);
  }), []);

  useEffect(() => {
    let cancelled = false;
    let restoring: Promise<void> | null = null;
    const restoreDriveSession = (): Promise<void> => {
      if (!navigator.onLine || restoring) return restoring || Promise.resolve();
      const currentRestore = (async () => {
        const session = await restoreGoogleDriveSession();
        if (cancelled) return;
        googleDriveSessionRef.current = session;
        setGoogleDriveSession(session);
        if (!session) {
          setDriveSettingsReady(false);
          setGoogleDriveSettingsDate(null);
          setGoogleDriveBooks([]);
          setSyncError(null);
          return;
        }
        await loadDriveData(session);
      })();
      restoring = currentRestore;
      driveSessionRefreshPromiseRef.current = currentRestore;
      void currentRestore.catch((error: unknown) => {
        if (!cancelled && navigator.onLine) {
          setSyncError(t('sync.connectError', settings.language, { message: error instanceof Error ? error.message : String(error) }));
        }
      }).finally(() => {
        if (restoring === currentRestore) restoring = null;
        if (driveSessionRefreshPromiseRef.current === currentRestore) driveSessionRefreshPromiseRef.current = null;
      });
      return currentRestore;
    };
    const handleOnline = () => {
      const session = googleDriveSessionRef.current;
      if (session) {
        void loadDriveData(session, false).catch((error: unknown) => {
          if (navigator.onLine) {
            setSyncError(t('sync.connectError', settings.language, { message: error instanceof Error ? error.message : String(error) }));
          }
        });
      } else {
        void restoreDriveSession();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !googleDriveSessionRef.current) {
        void restoreDriveSession();
      }
    };
    if (navigator.onLine) void restoreDriveSession();
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      cancelled = true;
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  useEffect(() => {
    if (!googleDriveSession || !isOnline || !driveDecidedRef.current) return;
    setIsDriveBusy(true);
    void syncPendingGoogleDriveReaderData(googleDriveSession.accessToken)
      .then(() => setSyncError(null))
      .catch((error: unknown) => {
        if (navigator.onLine) {
          setSyncError(t('sync.pending', settings.language, { message: error instanceof Error ? error.message : String(error) }));
        }
      })
      .finally(() => {
        setIsDriveBusy(false);
      });
  }, [googleDriveSession, isOnline]);

  // When Google Drive session becomes active while a book is open, check if reader data can be synced
  useEffect(() => {
    if (!googleDriveSession || !currentEpub || !currentBookId || !navigator.onLine || !driveDecidedRef.current) return;
    const title = currentEpub.metadata.title;
    const creator = currentEpub.metadata.creator;
    const bookKey = `yomisuba_book_${encodeURIComponent(`${title}|${creator}`)}`;
    const pos = localStorage.getItem(`${bookKey}_position`);
    const bm = localStorage.getItem(`${bookKey}_bookmark`);
    const an = localStorage.getItem(`${bookKey}_annotations`);
    const fav = localStorage.getItem(`${bookKey}_translation_favorites`);
    const isLocalEmpty = (!pos || (pos.includes('"page":0') && pos.includes('"spineIndex":0'))) && !bm && !an && !fav;

    if (isLocalEmpty) {
      void restoreGoogleDriveReaderData(googleDriveSession.accessToken, {
        bookKey,
        title,
        creator,
      }).then((readerData) => {
        if (readerData) {
          applyGoogleDriveReaderData(readerData);
          setSettingsRevision((rev) => rev + 1);
        }
      }).catch(() => undefined);
    }
  }, [googleDriveSession, currentEpub, currentBookId]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (!navigator.onLine || document.visibilityState !== 'visible' || !googleDriveSessionRef.current || driveSessionRefreshPromiseRef.current) return;
      const refresh = refreshGoogleDriveSession()
        .then((session) => {
          if (session) {
            googleDriveSessionRef.current = session;
            setGoogleDriveSession(session);
            void loadDriveData(session, false);
          } else {
            googleDriveSessionRef.current = null;
            setGoogleDriveSession(null);
            setDriveSettingsReady(false);
            setGoogleDriveSettingsDate(null);
            setGoogleDriveBooks([]);
            setSyncError(null);
          }
        })
        .catch((error: unknown) => {
          setSyncError(t('sync.renewError', settings.language, { message: error instanceof Error ? error.message : String(error) }));
        })
        .finally(() => {
          driveSessionRefreshPromiseRef.current = null;
        });
      driveSessionRefreshPromiseRef.current = refresh;
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  // Books managed by the app normally include their cover in metadata. If an older
  // managed book does not, load it once and cache the thumbnail on the Drive file.
  useEffect(() => {
    if (!googleDriveSession) return;
    const pending = googleDriveBooks.filter(
      (book) => !book.coverDataUrl && !cloudCoverAttemptsRef.current.has(book.id),
    );
    if (!pending.length) return;
    let cancelled = false;
    const hydrateDriveCovers = async () => {
      for (const cloudBook of pending) {
        if (cancelled) return;
        cloudCoverAttemptsRef.current.add(cloudBook.id);
        const localBook = recentBooksRef.current.find(
          (book) => book.cover && book.title === cloudBook.title && book.creator === cloudBook.creator,
        );
        const localCover = localBook?.cover;
        try {
          const coverDataUrl = localCover
            ? await createCoverThumbnailDataUrl(localCover)
            : await loadGoogleDriveBookCover(googleDriveSession.accessToken, cloudBook);
          if (cancelled || !coverDataUrl) continue;
          if (localCover) {
            void updateGoogleDriveBookCover(googleDriveSession.accessToken, cloudBook, coverDataUrl)
              .catch(() => undefined);
          }
          setGoogleDriveBooks((books) =>
            books.map((item) => (item.id === cloudBook.id ? { ...item, coverDataUrl } : item)),
          );
        } catch {
          // Keep the placeholder icon when a cover cannot be read from Drive.
        }
      }
    };
    void hydrateDriveCovers();
    return () => { cancelled = true; };
  }, [googleDriveSession, googleDriveBooks]);

  // Screen Wake Lock to keep screen awake while app is active
  useEffect(() => {
    let wakeLock: any = null;
    let isReleased = false;

    const requestWakeLock = async () => {
      if ('wakeLock' in navigator && document.visibilityState === 'visible' && !isReleased) {
        try {
          wakeLock = await (navigator as any).wakeLock.request('screen');
          wakeLock?.addEventListener('release', () => {
            wakeLock = null;
          });
        } catch (err) {
          // Wake lock request might fail (e.g. low battery, tab not active)
        }
      }
    };

    void requestWakeLock();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void requestWakeLock();
      } else {
        if (wakeLock) {
          void wakeLock.release();
          wakeLock = null;
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isReleased = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (wakeLock) {
        void wakeLock.release();
        wakeLock = null;
      }
    };
  }, []);

  const handleUpdateSettings = (newSettings: Partial<ReaderSettingsState>) => {
    setSettings((prev) => ({ ...prev, ...newSettings }));
    settingsRevisionRef.current += 1;
    setSettingsRevision(settingsRevisionRef.current);
  };

  const openBook = async (fileOrBlob: File | Blob, preferredId?: string, preferredName?: string, forceDriveRestore = false) => {
    const requestId = ++openBookRequestIdRef.current;
    setIsLoading(true);
    setOpeningStep('reading');
    setErrorMessage(null);

    try {
      if (currentEpub) {
        currentEpub.close();
        setCurrentEpub(null);
        setCurrentBookId(null);
      }

      const buffer = await fileOrBlob.arrayBuffer();
      if (requestId !== openBookRequestIdRef.current) return;
      const parsed = await parseEpub(buffer);
      if (requestId !== openBookRequestIdRef.current) return;

      // The book opens with the reading data this device keeps: Drive holds something newer only after
      // another device wrote there and the person chose to load it (or on a device that had nothing). Only
      // then is Drive waited for, once per book; otherwise opening never depends on the network.
      const bookKey = `yomisuba_book_${encodeURIComponent(`${parsed.metadata.title}|${parsed.metadata.creator}`)}`;
      const takeFromDrive = forceDriveRestore || bookNeedsPull(bookKey);
      let driveSession = googleDriveSession;
      if (takeFromDrive && !driveSession && driveSessionRefreshPromiseRef.current && navigator.onLine) {
        setOpeningStep('drive');
        try {
          await driveSessionRefreshPromiseRef.current;
          driveSession = googleDriveSessionRef.current;
        } catch {
          // continue with local data
        }
      }
      if (requestId !== openBookRequestIdRef.current) return;

      // Drive's reading data is only taken once it is settled that Drive's data is wanted.
      if (takeFromDrive && driveSession && navigator.onLine && (driveDecidedRef.current || forceDriveRestore)) {
        setOpeningStep('drive');
        try {
          const readerData = await restoreGoogleDriveReaderData(driveSession.accessToken, {
            bookKey,
            title: parsed.metadata.title,
            creator: parsed.metadata.creator,
          });
          // Changes of this book still waiting to go up (made offline, or from the vocabulary panel) are
          // newer than Drive's copy: they go up instead of being overwritten by it.
          if (getPendingGoogleDriveReaderData()[bookKey]) {
            void syncPendingGoogleDriveReaderData(driveSession.accessToken).catch(() => undefined);
          } else if (readerData) {
            applyGoogleDriveReaderData(readerData);
          }
          markBookPulled(bookKey);
        } catch (error) {
          if (navigator.onLine) {
            setSyncError(t('sync.readingUpdateError', settings.language, { message: error instanceof Error ? error.message : String(error) }));
          }
        }
      }
      if (requestId !== openBookRequestIdRef.current) return;

      const name = preferredName || (fileOrBlob instanceof File ? fileOrBlob.name : `${parsed.metadata.title}.epub`);
      const id = preferredId || createBookId(name, parsed.metadata.title, parsed.metadata.creator);
      const recentBook: RecentBook = {
        id,
        name,
        title: parsed.metadata.title,
        creator: parsed.metadata.creator,
        lastOpened: Date.now(),
        blob: new Blob([buffer], { type: 'application/epub+zip' }),
        cover: parsed.coverBlob,
      };
      setOpeningStep('saving');
      try {
        await saveRecentBook(recentBook);
        if (requestId !== openBookRequestIdRef.current) return;
        // Checked: a write that did not stick would only show up at the next launch, as a missing book.
        if (!(await isRecentBookSaved(id))) throw new Error('The book was not found after saving it.');
        setLastBookId(id);
        void requestPersistentStorage();
      } catch (err) {
        console.warn('No se pudo guardar el libro en la biblioteca local:', err);
        setErrorMessage(t('shelf.saveFailed', settings.language));
      }
      if (requestId !== openBookRequestIdRef.current) return;
      setRecentBooks((books) => [recentBook, ...books.filter((book) => book.id !== id)].slice(0, MAX_SHELF_BOOKS));

      // Auto-detect writing mode and progression direction based on language and metadata
      const lang = parsed.metadata.language?.toLowerCase() || '';
      const isJapaneseOrRtl =
        lang.startsWith('ja') ||
        lang.startsWith('zh') ||
        parsed.metadata.direction === 'rtl';

      if (isJapaneseOrRtl) {
        handleUpdateSettings({
          writingMode: 'vertical-rl',
          progressionDirection: 'rtl',
          fontFamily: 'mincho',
        });
      } else {
        handleUpdateSettings({
          writingMode: 'horizontal-tb',
          progressionDirection: 'ltr',
          fontFamily: 'serif',
        });
      }
      setCurrentBookId(id);
      setCurrentEpub(parsed);
    } catch (err: any) {
      if (requestId !== openBookRequestIdRef.current) return;
      console.error('Error al abrir el archivo EPUB:', err);
      setErrorMessage(
        err?.message || t('drive.alertReadEpubError', settings.language)
      );
    } finally {
      if (requestId === openBookRequestIdRef.current) {
        setIsLoading(false);
        setOpeningStep(null);
      }
    }
  };

  const openBookRef = React.useRef(openBook);
  openBookRef.current = openBook;

  const handleFileLoaded = (fileOrBlob: File | Blob) => {
    void openBook(fileOrBlob);
  };

  // What other apps share with Yomisuba (text, an address, a file) opens as a book.
  const openSharedRef = React.useRef<(payload: SharedPayload) => void>(() => undefined);
  openSharedRef.current = (payload) => {
    isOpeningSharedRef.current = true;
    const language = settings.language;
    setIsLoading(true);
    setOpeningStep('reading');
    const failed = (message: string) => {
      setOpeningStep(null);
      setErrorMessage(t('import.sharedFailed', language, { message }));
    };
    if (payload.error) { setIsLoading(false); failed(payload.error); return; }
    sharedToBook(payload, {
      textAuthor: t('import.textFileAuthor', language),
      htmlAuthor: t('import.htmlFileAuthor', language),
      comicAuthor: t('import.comicFileAuthor', language),
      fallbackAuthor: t('import.htmlFileAuthor', language),
      pastedAuthor: t('import.pastedAuthor', language),
    }).then((file) => openBook(file), (error) => {
      setIsLoading(false);
      failed(error instanceof Error ? error.message : String(error));
    });
  };
  useEffect(() => watchSharedContent((payload) => openSharedRef.current(payload)), []);

  // A part of another app's screen to read (the floating button over other apps).
  const [screenCapture, setScreenCapture] = useState<ScreenCapture | null>(null);
  useEffect(() => watchScreenCaptures(setScreenCapture), []);
  // Back to the other app first; the page goes a moment later, so that Yomisuba's own screen never shows
  // in between (the page shows that app's screen, the same that comes back).
  const closeScreenCapture = () => {
    const closing = screenCapture;
    void returnToCapturedApp();
    window.setTimeout(() => setScreenCapture((current) => (current === closing ? null : current)), 700);
  };

  useEffect(() => {
    let cancelled = false;
    // The last book opens again only if the reader has not started doing something on the home screen
    // meanwhile (a review, the shelf, an update): it would open on top of it.
    // Answering what the app asks on starting (which Drive data to keep) is not doing something else.
    let acted = false;
    const onAction = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('[role="alertdialog"]')) return;
      acted = true;
    };
    window.addEventListener('pointerdown', onAction, { capture: true });
    window.addEventListener('keydown', onAction, { capture: true });
    const busyOnHome = () => acted || getUpdateInstallState().kind !== 'idle';
    const restoreLibrary = async () => {
      try {
        const books = await listRecentBooks(MAX_SHELF_BOOKS);
        if (cancelled) return;
        const visibleBooks = books.slice(0, MAX_SHELF_BOOKS);
        setRecentBooks(visibleBooks);
        // Books that an earlier version left in the WebView's storage move to the app's own files,
        // in the background: they are listed meanwhile.
        void migrateBooksToNativeStorage();

        const hydrateCovers = async () => {
          for (const book of visibleBooks) {
            if (book.cover) continue;
            let full: RecentBook;
            try {
              full = await loadRecentBook(book);
            } catch {
              continue;
            }
            const cover = await extractEpubCoverBlob(full.blob);
            if (cancelled || !cover) continue;
            try {
              const stored = await getRecentBook(book.id);
              await saveRecentBook({ ...(stored || full), cover: stored?.cover || cover });
            } catch {
              // Cover display still works from memory if persistence fails.
            }
            if (cancelled) return;
            setRecentBooks((current) =>
              current.map((item) => (item.id === book.id && !item.cover ? { ...item, cover } : item))
            );
          }
        };
        void hydrateCovers();

        // If the app was launched by a share action from another app, do not restore the last book;
        // the shared content will open as its own book instead.
        const pendingShared = await checkPendingShared();
        if (pendingShared || isOpeningSharedRef.current || cancelled) return;
        // Opened for a capture of another app: it is read there, not the last book.
        if (await screenCapturePending()) return;

        if (busyOnHome()) return;

        const lastBookId = getLastBookId();
        if (lastBookId) {
          // Reading a long book from the device's files takes a moment: the home screen says so.
          const requestBefore = openBookRequestIdRef.current;
          setOpeningStep('reading');
          const listed = books.find((book) => book.id === lastBookId);
          const lastBook = await Promise.resolve(listed && listed.blobLoaded !== false ? listed : getRecentBook(lastBookId))
            .finally(() => {
              if (openBookRequestIdRef.current === requestBefore) setOpeningStep(null);
            });
          if (lastBook && !cancelled && !isOpeningSharedRef.current && !busyOnHome()) {
            await openBook(lastBook.blob, lastBook.id, lastBook.name);
          }
        }
      } catch (err) {
        console.warn('No se pudo restaurar la biblioteca local:', err);
        setErrorMessage(t('shelf.restoreFailed', settings.language));
      }
    };
    void requestPersistentStorage();
    void restoreLibrary().finally(() => {
      window.removeEventListener('pointerdown', onAction, { capture: true });
      window.removeEventListener('keydown', onAction, { capture: true });
    });
    return () => {
      cancelled = true;
      window.removeEventListener('pointerdown', onAction, { capture: true });
      window.removeEventListener('keydown', onAction, { capture: true });
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Opens a book of the shelf; with `search`, the book opens with that search already made. */
  const handleOpenRecent = (book: RecentBook, search?: string) => {
    void (async () => {
      const requestBefore = openBookRequestIdRef.current;
      setOpeningStep('reading');
      try {
        const full = await loadRecentBook(book);
        setInitialSearch(search?.trim() || null);
        await openBook(full.blob, full.id, full.name);
      } catch (error) {
        if (openBookRequestIdRef.current === requestBefore) setOpeningStep(null);
        setErrorMessage(error instanceof Error ? error.message : String(error));
      }
    })();
  };

  /** Asks how a book is deleted; null when the person cancels. */
  const askDeleteBook = (request: DeleteBookRequest): Promise<DeleteBookChoice | null> => new Promise((resolve) => {
    deleteAnswerRef.current = resolve;
    setDeleteRequest(request);
  });

  const answerDeleteBook = (choice: DeleteBookChoice | null) => {
    setDeleteRequest(null);
    const answer = deleteAnswerRef.current;
    deleteAnswerRef.current = null;
    answer?.(choice);
  };

  /** Removes from this device everything saved about a book: progress, bookmarks, notes, favorites, history. */
  const handleDeleteBookData = (bookKey: string) => {
    removePendingGoogleDriveReaderData(bookKey);
    for (const key of bookDataKeys(bookKey)) {
      try {
        localStorage.removeItem(key);
      } catch {
        // Nothing else to do without storage.
      }
    }
  };

  const handleRemoveRecentBook = async (book: RecentBook) => {
    setIsDriveBusy(true);
    setErrorMessage(null);
    try {
      let cloudBook: GoogleDriveBook | null = null;
      if (googleDriveSession) {
        cloudBook = await findGoogleDriveBookForRecentBook(googleDriveSession.accessToken, book);
      }

      // Cancelling cancels everything; by default only the book goes and its data stays.
      const choice = await askDeleteBook({
        title: book.title,
        scope: 'device',
        hasDriveCopy: Boolean(cloudBook),
        signedIn: Boolean(googleDriveSession),
      });
      if (!choice) return;

      if (choice.alsoDrive && cloudBook && googleDriveSession) {
        await deleteGoogleDriveBook(googleDriveSession.accessToken, cloudBook, { keepData: choice.keepData });
        setGoogleDriveBooks(await listGoogleDriveBooks(googleDriveSession.accessToken));
      }
      await deleteRecentBook(book.id);
      setRecentBooks((books) => books.filter((item) => item.id !== book.id));
      if (!choice.keepData) handleDeleteBookData(bookKeyOf(book.title, book.creator));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setIsDriveBusy(false);
    }
  };

  const handleCloseBook = () => {
    setInitialSearch(null);
    if (currentEpub) {
      currentEpub.close();
      setCurrentEpub(null);
    }
    setCurrentBookId(null);
  };

  const runDriveAction = async (action: () => Promise<void>) => {
    setIsDriveBusy(true);
    try {
      await action();
      setSyncError(null);
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsDriveBusy(false);
    }
  };

  const handleGoogleDriveSignIn = () => {
    setSyncError(null);
    setIsGoogleDriveSignInPending(true);
    void runDriveAction(async () => {
      const session = await signInToGoogleDrive();
      setGoogleDriveSession(session);
      googleDriveSessionRef.current = session;
      void loadDriveData(session);
    }).finally(() => setIsGoogleDriveSignInPending(false));
  };

  const handleCopyGoogleDriveDiagnostics = async () => {
    await writeClipboardText(getGoogleDriveAuthDiagnostics());
  };

  const handleGoogleDriveSignOut = () => {
    void runDriveAction(async () => {
      await signOutGoogleDrive();
      driveDecidedRef.current = false;
      googleDriveSessionRef.current = null;
      setGoogleDriveSession(null);
      setDriveSettingsReady(false);
      setGoogleDriveSettingsDate(null);
      setGoogleDriveBooks([]);
      setDriveStudy({ status: 'idle', books: [] });
    });
  };

  const handleLoadDriveStudyBooks = async () => {
    if (!googleDriveSession) return;
    setDriveStudy((state) => ({ ...state, status: 'loading', error: undefined }));
    try {
      const local = listStoredBooks(localStorage, recentBooks.map((book) => ({
        bookKey: bookKeyOf(book.title, book.creator),
        title: book.title,
        creator: book.creator,
      })));
      const localKeys = new Set(local.map((book) => book.bookKey));
      const books: DriveStudyBook[] = await listGoogleDriveStudyBooks(
        googleDriveSession.accessToken,
        new Set(local.map((book) => bookFolderName(book))),
      );
      setDriveStudy({ status: 'done', books: books.filter((book) => !localKeys.has(book.bookKey)) });
    } catch (error) {
      setDriveStudy({ status: 'error', books: [], error: error instanceof Error ? error.message : String(error) });
    }
  };

  const handleRestoreDriveSettings = () => {
    if (!googleDriveSession || !window.confirm(t('drive.confirmRestoreSettings', settings.language))) return;
    void runDriveAction(async () => {
      const restored = await restoreGoogleDriveSettings(googleDriveSession.accessToken);
      setSettings({ ...DEFAULT_SETTINGS, ...restored });
      await claimGoogleDriveWriter(googleDriveSession.accessToken, thisDevice()).catch(() => undefined);
      lastWriterCheckRef.current = Date.now();
      driveDecidedRef.current = true;
      setDriveSettingsReady(true);
      settingsRevisionRef.current += 1;
      setSettingsRevision(settingsRevisionRef.current);
    });
  };

  const handleUploadDriveBook = (book: RecentBook) => {
    if (!googleDriveSession) return;
    void runDriveAction(async () => {
      await uploadGoogleDriveBook(googleDriveSession.accessToken, await loadRecentBook(book));
      setGoogleDriveBooks(await listGoogleDriveBooks(googleDriveSession.accessToken));
    });
  };

  const handleDeleteDriveBook = async (cloudBook: GoogleDriveBook) => {
    if (!googleDriveSession) return;
    const choice = await askDeleteBook({ title: cloudBook.title, scope: 'drive', hasDriveCopy: true, signedIn: true });
    if (!choice) return;
    void runDriveAction(async () => {
      await deleteGoogleDriveBook(googleDriveSession.accessToken, cloudBook, { keepData: choice.keepData });
      setGoogleDriveBooks(await listGoogleDriveBooks(googleDriveSession.accessToken));
    });
  };

  const handleDownloadDriveBook = (cloudBook: GoogleDriveBook) => {
    if (!googleDriveSession || !window.confirm(
      t('drive.confirmDownloadBook', settings.language, { title: cloudBook.title }),
    )) return;
    void runDriveAction(async () => {
      const book = await downloadGoogleDriveBook(googleDriveSession.accessToken, cloudBook);
      setRecentBooks((books) => [book, ...books.filter((item) => item.id !== book.id)].slice(0, MAX_SHELF_BOOKS));
      await openBook(book.blob, book.id, book.name);
    });
  };

  const handleBookDataChange = (data: ReaderBookBackup) => {
    queueGoogleDriveReaderData(data);
    if (!googleDriveSession || !navigator.onLine || !driveDecidedRef.current) return;
    void checkDriveWriter(googleDriveSession).then((stillWriter) => {
      if (stillWriter) return saveGoogleDriveReaderData(googleDriveSession.accessToken, data);
      return undefined;
    }).catch((error: unknown) => {
      if (navigator.onLine) {
        setSyncError(t('sync.saveProgressError', settings.language, { message: error instanceof Error ? error.message : String(error) }));
      }
    });
  };

  const handleRefreshDriveBooks = () => {
    if (!googleDriveSession) return;
    void runDriveAction(async () => {
      await loadDriveData(googleDriveSession, false);
    });
  };

  const isCurrentBookUploaded = React.useMemo(() => {
    if (!currentEpub || !googleDriveBooks.length) return false;
    const title = currentEpub.metadata.title?.toLowerCase().trim();
    return googleDriveBooks.some((b) => {
      const bTitle = b.title?.toLowerCase().trim();
      return Boolean(title && bTitle && (bTitle === title || bTitle.includes(title) || title.includes(bTitle)));
    });
  }, [currentEpub, googleDriveBooks]);

  const handleUploadCurrentBook = () => {
    if (!googleDriveSession || !currentEpub) return;
    const currentBook = recentBooks.find((b) => b.title === currentEpub.metadata.title);
    if (!currentBook) {
      alert(t('drive.alertNoLocalBook', settings.language));
      return;
    }
    handleUploadDriveBook(currentBook);
  };

  return (
    <LanguageProvider language={settings.language} translationLanguage={settings.translationLanguage}>
      <div className="fixed inset-0 w-full h-full overflow-hidden select-none bg-stone-100 dark:bg-zinc-950">
        {errorMessage && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 max-w-md bg-red-600 text-white text-xs px-4 py-3 rounded-xl shadow-xl flex items-center justify-between gap-3 animate-bounce">
            <span>{errorMessage}</span>
            <button
              onClick={() => setErrorMessage(null)}
              className="text-white/80 hover:text-white font-bold text-sm"
            >
              ✕
            </button>
          </div>
        )}

        {currentEpub && currentBookId ? (
          <EpubReader
            key={currentBookId}
            epub={currentEpub}
            onCloseBook={handleCloseBook}
            settings={effectiveSettings}
            selectedTheme={settings.theme}
            onUpdateSettings={handleUpdateSettings}
            onBookDataChange={handleBookDataChange}
            googleDriveSession={googleDriveSession}
            isDriveBusy={isDriveBusy}
            syncError={syncError}
            onRetry={handleRetrySync}
            lastSyncedDate={googleDriveSettingsDate}
            isBookUploaded={isCurrentBookUploaded}
            onUploadBook={handleUploadCurrentBook}
            initialSearch={initialSearch ?? undefined}
          />
        ) : (
          <FileDropZone
            onFileLoaded={handleFileLoaded}
            onOpenRecent={handleOpenRecent}
            onRemoveRecentBook={(book) => { void handleRemoveRecentBook(book); }}
            recentBooks={recentBooks}
            isLoading={isLoading}
            googleDriveConfigured={googleDriveConfigured}
            googleDriveSession={googleDriveSession}
            googleDriveSettingsDate={googleDriveSettingsDate}
            googleDriveBooks={googleDriveBooks}
            isDriveBusy={isDriveBusy}
            isGoogleDriveSignInPending={isGoogleDriveSignInPending}
            googleDriveError={syncError}
            onCopyGoogleDriveDiagnostics={handleCopyGoogleDriveDiagnostics}
            onGoogleDriveSignIn={handleGoogleDriveSignIn}
            onGoogleDriveSignOut={handleGoogleDriveSignOut}
            onRestoreDriveSettings={handleRestoreDriveSettings}
            onUploadDriveBook={handleUploadDriveBook}
            onDownloadDriveBook={handleDownloadDriveBook}
            onDeleteDriveBook={(book) => { void handleDeleteDriveBook(book); }}
            onDeleteBookData={handleDeleteBookData}
            onBookDataChange={handleBookDataChange}
            driveStudy={driveStudy}
            onLoadDriveStudyBooks={googleDriveSession ? () => { void handleLoadDriveStudyBooks(); } : undefined}
            onRefreshDriveBooks={handleRefreshDriveBooks}
            onUpdateSettings={handleUpdateSettings}
          />
        )}
      </div>
      {openingStep && !(currentEpub && currentBookId) && (
        <div
          role="status"
          aria-live="polite"
          className="fixed z-40 left-1/2 -translate-x-1/2 bottom-[max(calc(env(safe-area-inset-bottom,0px)+16px),24px)] flex items-center gap-2 rounded-full px-4 py-2 shadow-lg backdrop-blur-md pointer-events-none text-sm bg-white/90 text-zinc-700 dark:bg-zinc-900/90 dark:text-zinc-200"
        >
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>{t(`opening.${openingStep}`, settings.language)}</span>
        </div>
      )}
      {screenCapture && (
        <ScreenCaptureView capture={screenCapture} settings={settings} onClose={closeScreenCapture} />
      )}
      <DeleteBookModal
        request={deleteRequest}
        onConfirm={answerDeleteBook}
        onCancel={() => answerDeleteBook(null)}
      />
      <DriveConflictModal
        conflict={driveConflict}
        onLoad={() => answerDriveConflict('load')}
        onKeep={() => answerDriveConflict('keep')}
      />
    </LanguageProvider>
  );
};

export default App;
