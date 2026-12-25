import { Capacitor, registerPlugin } from '@capacitor/core';
import type { CroppedRegion } from './imageText';

/**
 * Reading other apps (a book in Kindle, a manga app): a floating button over them; pressed, it takes the
 * screen, the person draws round a part, and Yomisuba opens with that part to read, over the screen it was
 * taken from. The Android side (ScreenReaderPlugin, ScreenReaderService) does the taking.
 */

export interface ScreenReaderStatus {
  /** Whether Android lets Yomisuba show its button over other apps. */
  overlayAllowed: boolean;
  /** Whether the button is showing (the service is running). */
  running: boolean;
}

/** What was taken: the whole screen and the part drawn round, both as JPEG in base64. */
interface NativeCapture {
  screen?: string;
  crop?: string;
  cropWidth?: number;
  cropHeight?: number;
}

interface ScreenReaderPlugin {
  status(): Promise<ScreenReaderStatus>;
  requestOverlayPermission(): Promise<void>;
  start(labels: ScreenReaderLabels): Promise<ScreenReaderStatus>;
  stop(): Promise<ScreenReaderStatus>;
  setLabels(labels: ScreenReaderLabels): Promise<void>;
  getPending(): Promise<NativeCapture>;
  /** Back to the app the screen was taken from. */
  finish(): Promise<void>;
  captureShown(): Promise<void>;
  hasPending(): Promise<{ pending: boolean }>;
  addListener(event: 'capture', listener: () => void): Promise<{ remove: () => Promise<void> }>;
}

const ScreenReader = registerPlugin<ScreenReaderPlugin>('ScreenReader');

export const screenReaderAvailable = (): boolean =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

export const screenReaderStatus = (): Promise<ScreenReaderStatus> => ScreenReader.status();
export const requestOverlayPermission = (): Promise<void> => ScreenReader.requestOverlayPermission();
/** The texts the Android side shows, in the app's language. */
export interface ScreenReaderLabels {
  /** Over the screen while drawing round a part. */
  hint: string;
  cancel: string;
  /** The notification that keeps the button running. */
  notificationTitle: string;
  notificationText: string;
  stop: string;
}

export const startScreenReader = (labels: ScreenReaderLabels): Promise<ScreenReaderStatus> => ScreenReader.start(labels);
export const stopScreenReader = (): Promise<ScreenReaderStatus> => ScreenReader.stop();
/** Leaves the texts in the app's language for the button turned on from Android's quick settings. */
export const rememberScreenReaderLabels = (labels: ScreenReaderLabels): Promise<void> =>
  ScreenReader.setLabels(labels).catch(() => undefined);
export const returnToCapturedApp = (): Promise<void> => ScreenReader.finish().catch(() => undefined);
/** The page of a capture shows: Android takes away the screen that covered the switch to Yomisuba. */
export const captureShown = (): Promise<void> => ScreenReader.captureShown().catch(() => undefined);
/** Whether Yomisuba was opened for a capture, which then is read instead of reopening the last book. */
export const screenCapturePending = async (): Promise<boolean> => {
  if (!screenReaderAvailable()) return false;
  try {
    return (await ScreenReader.hasPending()).pending;
  } catch {
    return false;
  }
};

/**
 * A capture to read: the screen it comes from, and the part drawn round as the cut to read. Without a cut,
 * the dictionary's button was pressed: a word is to be looked up over that screen.
 */
export interface ScreenCapture {
  screen: string;
  crop?: CroppedRegion;
}

const asCapture = (native: NativeCapture): ScreenCapture | null => {
  if (!native.screen) return null;
  if (!native.crop) return { screen: `data:image/jpeg;base64,${native.screen}` };
  return {
    screen: `data:image/jpeg;base64,${native.screen}`,
    crop: {
      mimeType: 'image/jpeg',
      base64: native.crop,
      dataUrl: `data:image/jpeg;base64,${native.crop}`,
      width: native.cropWidth || 0,
      height: native.cropHeight || 0,
    },
  };
};

/** Calls back with each capture taken over another app, also one waiting from before the app started. */
export function watchScreenCaptures(onCapture: (capture: ScreenCapture) => void): () => void {
  if (!screenReaderAvailable()) return () => {};
  let removed = false;
  let remove: (() => Promise<void>) | undefined;
  const pickUp = () => {
    void ScreenReader.getPending().then((native) => {
      const capture = asCapture(native);
      if (capture && !removed) onCapture(capture);
    }).catch(() => undefined);
  };
  void ScreenReader.addListener('capture', pickUp).then((handle) => {
    if (removed) void handle.remove();
    else remove = handle.remove;
  });
  pickUp();
  return () => {
    removed = true;
    if (remove) void remove();
  };
}

// Whether a capture is on screen: the reader's back gesture yields to it.
let captureViewOpen = false;
export const setCaptureViewOpen = (open: boolean): void => { captureViewOpen = open; };
export const isCaptureViewOpen = (): boolean => captureViewOpen;
