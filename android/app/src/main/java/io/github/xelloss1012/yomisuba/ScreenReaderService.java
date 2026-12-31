package io.github.xelloss1012.yomisuba;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.drawable.GradientDrawable;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.ImageView;
import androidx.core.app.NotificationCompat;
import com.getcapacitor.JSObject;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

/**
 * The floating button over other apps. Pressed, it takes the screen (as the screen recording Android lets
 * Yomisuba make, kept going while the button shows), lets the person draw round a part over it, and hands
 * that part to Yomisuba to read. Long-pressed, from its notification or from the app, it goes away.
 */
public class ScreenReaderService extends Service {
    static final String EXTRA_RESULT_CODE = "resultCode";
    static final String EXTRA_RESULT_DATA = "resultData";
    static final String EXTRA_HINT = "hint";
    static final String EXTRA_CANCEL = "cancel";
    static final String EXTRA_TITLE = "title";
    static final String EXTRA_TEXT = "text";
    static final String EXTRA_STOP = "stop";
    private static final String ACTION_STOP = "io.github.xelloss1012.yomisuba.STOP_SCREEN_READER";
    private static final String CHANNEL_ID = "screen_reader";
    private static final int NOTIFICATION_ID = 4417;

    private static final String ACTION_DICTIONARY = "dictionary";
    private static final String ACTION_READ = "read";
    private static volatile boolean running;
    // The buttons show, but Android stopped the recording (the screen turned off): a new one is asked for.
    private static volatile boolean paused;

    static boolean isRunning() {
        return running;
    }

    static boolean needsProjection() {
        return running && paused;
    }

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Object imageLock = new Object();
    private WindowManager windowManager;
    private MediaProjection projection;
    private MediaProjection.Callback projectionCallback;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private HandlerThread imageThread;
    private Handler imageHandler;
    private Image latestImage;
    private int screenWidth;
    private int screenHeight;
    private int screenDensity;
    private ImageView bubble;
    private WindowManager.LayoutParams bubbleParams;
    // The dictionary's button, under the main one, which it follows.
    private ImageView searchBubble;
    private WindowManager.LayoutParams searchParams;
    private SelectionView selection;
    private String hint = "";
    private String cancel = "Cancel";
    private String notificationTitle = "Yomisuba";
    private String notificationText = "";
    private String stopLabel = "Stop";
    // What a button was pressed for while the recording was stopped.
    private String pendingAction;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (projection != null) return START_NOT_STICKY;

        hint = valueOr(intent.getStringExtra(EXTRA_HINT), hint);
        cancel = valueOr(intent.getStringExtra(EXTRA_CANCEL), cancel);
        notificationTitle = valueOr(intent.getStringExtra(EXTRA_TITLE), notificationTitle);
        notificationText = valueOr(intent.getStringExtra(EXTRA_TEXT), notificationText);
        stopLabel = valueOr(intent.getStringExtra(EXTRA_STOP), stopLabel);

        boolean resuming = bubble != null;
        if (!startProjection(intent)) {
            if (!resuming) stopSelf();
            return START_NOT_STICKY;
        }
        if (!resuming) {
            showBubble();
            running = true;
            ScreenReaderTileService.refresh(this);
        }
        paused = false;
        // A button pressed while the recording was stopped: what it was pressed for, now.
        if (pendingAction != null) {
            String action = pendingAction;
            pendingAction = null;
            handler.postDelayed(() -> {
                if (ACTION_DICTIONARY.equals(action)) openDictionary();
                else takeScreen();
            }, 400);
        }
        return START_NOT_STICKY;
    }

    /** The screen recording Android allowed, started (again): Android asks anew for each one. */
    private boolean startProjection(Intent intent) {
        startInForeground(notificationTitle, notificationText, stopLabel);
        int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0);
        Intent data = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent.class)
            : intent.getParcelableExtra(EXTRA_RESULT_DATA);
        MediaProjectionManager manager = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        try {
            projection = manager == null || data == null ? null : manager.getMediaProjection(resultCode, data);
        } catch (Exception exception) {
            projection = null;
        }
        if (projection == null) return false;
        // Android stops the recording itself (the screen turned off, its "sharing the screen" controls): the
        // buttons stay, and the next one pressed asks for a new recording.
        projectionCallback = new MediaProjection.Callback() {
            @Override
            public void onStop() {
                handler.post(ScreenReaderService.this::pauseProjection);
            }
        };
        projection.registerCallback(projectionCallback, handler);

        if (windowManager == null) windowManager = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        readScreenSize();
        if (imageThread == null) {
            imageThread = new HandlerThread("yomisuba-screen-reader");
            imageThread.start();
            imageHandler = new Handler(imageThread.getLooper());
        }
        imageReader = newImageReader();
        virtualDisplay = projection.createVirtualDisplay(
            "yomisuba-screen-reader",
            screenWidth,
            screenHeight,
            screenDensity,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader.getSurface(),
            null,
            handler
        );
        return true;
    }

    /** The recording stopped by Android: its pieces let go, the buttons kept. */
    private void releaseProjection() {
        if (virtualDisplay != null) virtualDisplay.release();
        virtualDisplay = null;
        synchronized (imageLock) {
            if (latestImage != null) latestImage.close();
            latestImage = null;
        }
        if (imageReader != null) imageReader.close();
        imageReader = null;
        if (projection != null && projectionCallback != null) projection.unregisterCallback(projectionCallback);
        projectionCallback = null;
    }

    private void pauseProjection() {
        if (projection == null) return;
        releaseProjection();
        projection = null;
        paused = true;
        // Not recording, so not a screen recording service any more; its notification stays, to stop it.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_DETACH);
    }

    /** Android's question about recording the screen again; then the action pressed is done. */
    private void askForProjection(String action) {
        pendingAction = action;
        Intent ask = new Intent(this, ProjectionRequestActivity.class);
        ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
        startActivity(ask);
    }

    private static String valueOr(String value, String fallback) {
        return value == null || value.isEmpty() ? fallback : value;
    }

    private int dp(float value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private static int overlayType() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            : WindowManager.LayoutParams.TYPE_PHONE;
    }

    private void startInForeground(String title, String text, String stopLabel) {
        NotificationManager notifications = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && notifications != null) {
            NotificationChannel channel = new NotificationChannel(CHANNEL_ID, title, NotificationManager.IMPORTANCE_LOW);
            notifications.createNotificationChannel(channel);
        }
        Intent stopIntent = new Intent(this, ScreenReaderService.class).setAction(ACTION_STOP);
        PendingIntent stop = PendingIntent.getService(
            this,
            0,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_screen_reader)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .addAction(0, stopLabel, stop)
            .build();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    @SuppressWarnings("deprecation")
    private void readScreenSize() {
        DisplayMetrics metrics = new DisplayMetrics();
        windowManager.getDefaultDisplay().getRealMetrics(metrics);
        screenWidth = metrics.widthPixels;
        screenHeight = metrics.heightPixels;
        screenDensity = metrics.densityDpi;
    }

    /** The surface the screen is recorded into; only the latest picture is kept. */
    private ImageReader newImageReader() {
        ImageReader reader = ImageReader.newInstance(screenWidth, screenHeight, PixelFormat.RGBA_8888, 3);
        reader.setOnImageAvailableListener(source -> {
            Image image;
            try {
                image = source.acquireLatestImage();
            } catch (Exception exception) {
                return;
            }
            if (image == null) return;
            synchronized (imageLock) {
                if (latestImage != null) latestImage.close();
                latestImage = image;
            }
        }, imageHandler);
        return reader;
    }

    /**
     * Turned round: the buttons keep within the screen's new size, and the recording, when there is one,
     * takes it. (Also while Android has stopped the recording: else the size of a turned screen stayed,
     * and the buttons could not be moved below half of it.)
     */
    @Override
    public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        if (windowManager == null) return;
        int width = screenWidth;
        int height = screenHeight;
        readScreenSize();
        if (width == screenWidth && height == screenHeight) return;
        if (virtualDisplay != null) {
            ImageReader previous = imageReader;
            imageReader = newImageReader();
            virtualDisplay.resize(screenWidth, screenHeight, screenDensity);
            virtualDisplay.setSurface(imageReader.getSurface());
            synchronized (imageLock) {
                if (latestImage != null) latestImage.close();
                latestImage = null;
            }
            if (previous != null) previous.close();
        }
        keepBubblesOnScreen();
    }

    /** The buttons moved back inside the screen, should it have become smaller. */
    private void keepBubblesOnScreen() {
        if (bubbleParams == null || bubble == null) return;
        bubbleParams.x = Math.max(0, Math.min(bubbleParams.x, screenWidth - bubbleParams.width));
        bubbleParams.y = Math.max(0, Math.min(bubbleParams.y, screenHeight - bubbleParams.height));
        windowManager.updateViewLayout(bubble, bubbleParams);
        if (searchBubble != null) {
            placeSearchBubble();
            windowManager.updateViewLayout(searchBubble, searchParams);
        }
    }

    /** The screen as it was last recorded. */
    private Bitmap screenBitmap() {
        synchronized (imageLock) {
            if (latestImage == null) return null;
            Image.Plane plane = latestImage.getPlanes()[0];
            ByteBuffer buffer = plane.getBuffer();
            int pixelStride = plane.getPixelStride();
            int rowStride = plane.getRowStride();
            int width = latestImage.getWidth();
            int height = latestImage.getHeight();
            int rowPadding = rowStride - pixelStride * width;
            Bitmap padded = Bitmap.createBitmap(width + rowPadding / pixelStride, height, Bitmap.Config.ARGB_8888);
            buffer.rewind();
            padded.copyPixelsFromBuffer(buffer);
            if (rowPadding == 0) return padded;
            Bitmap exact = Bitmap.createBitmap(padded, 0, 0, width, height);
            padded.recycle();
            return exact;
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    private void showBubble() {
        int size = dp(52);
        ImageView view = new ImageView(this);
        view.setImageResource(R.mipmap.ic_launcher_round);
        view.setScaleType(ImageView.ScaleType.CENTER_CROP);
        GradientDrawable ring = new GradientDrawable();
        ring.setShape(GradientDrawable.OVAL);
        ring.setColor(Color.WHITE);
        ring.setStroke(dp(2), Color.rgb(79, 70, 229));
        view.setBackground(ring);
        view.setPadding(dp(3), dp(3), dp(3), dp(3));
        view.setAlpha(0.9f);
        view.setElevation(dp(6));

        bubbleParams = new WindowManager.LayoutParams(
            size,
            size,
            overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        );
        bubbleParams.gravity = Gravity.TOP | Gravity.START;
        bubbleParams.x = screenWidth - size - dp(8);
        bubbleParams.y = screenHeight / 3;
        view.setOnTouchListener(new BubbleTouch(false));
        windowManager.addView(view, bubbleParams);
        bubble = view;

        int searchSize = dp(40);
        ImageView search = new ImageView(this);
        search.setImageResource(R.drawable.ic_bubble_search);
        search.setScaleType(ImageView.ScaleType.CENTER_INSIDE);
        GradientDrawable disc = new GradientDrawable();
        disc.setShape(GradientDrawable.OVAL);
        disc.setColor(Color.rgb(79, 70, 229));
        search.setBackground(disc);
        search.setPadding(dp(8), dp(8), dp(8), dp(8));
        search.setAlpha(0.9f);
        search.setElevation(dp(6));
        searchParams = new WindowManager.LayoutParams(
            searchSize,
            searchSize,
            overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        );
        searchParams.gravity = Gravity.TOP | Gravity.START;
        placeSearchBubble();
        search.setOnTouchListener(new BubbleTouch(true));
        windowManager.addView(search, searchParams);
        searchBubble = search;
    }

    /** The dictionary's button, centred under the main one. */
    private void placeSearchBubble() {
        if (searchParams == null || bubbleParams == null) return;
        searchParams.x = bubbleParams.x + (bubbleParams.width - searchParams.width) / 2;
        int below = bubbleParams.y + bubbleParams.height + dp(8);
        searchParams.y = below + searchParams.height <= screenHeight ? below : bubbleParams.y - searchParams.height - dp(8);
    }

    private void setBubblesVisible(boolean visible) {
        int visibility = visible ? View.VISIBLE : View.INVISIBLE;
        if (bubble != null) bubble.setVisibility(visibility);
        if (searchBubble != null) searchBubble.setVisibility(visibility);
    }

    /**
     * Dragged, the buttons move together; tapped, the main one takes the screen to read a part of it and
     * the dictionary's one opens the dictionary over it; long-pressed, they go away.
     */
    private class BubbleTouch implements View.OnTouchListener {
        private final boolean dictionary;

        BubbleTouch(boolean dictionary) {
            this.dictionary = dictionary;
        }

        private float downX;
        private float downY;
        private int startX;
        private int startY;
        private boolean dragging;
        private boolean longPressed;
        private final Runnable longPress = () -> {
            longPressed = true;
            stopSelf();
        };

        @Override
        public boolean onTouch(View view, MotionEvent event) {
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    // The screen as it is now, for the limits of dragging (it may have turned meanwhile).
                    readScreenSize();
                    downX = event.getRawX();
                    downY = event.getRawY();
                    startX = bubbleParams.x;
                    startY = bubbleParams.y;
                    dragging = false;
                    longPressed = false;
                    handler.postDelayed(longPress, 800);
                    return true;
                case MotionEvent.ACTION_MOVE:
                    float dx = event.getRawX() - downX;
                    float dy = event.getRawY() - downY;
                    if (!dragging && Math.hypot(dx, dy) > dp(8)) {
                        dragging = true;
                        handler.removeCallbacks(longPress);
                    }
                    if (dragging && bubble != null) {
                        bubbleParams.x = Math.max(0, Math.min(screenWidth - bubbleParams.width, startX + Math.round(dx)));
                        bubbleParams.y = Math.max(0, Math.min(screenHeight - bubbleParams.height, startY + Math.round(dy)));
                        windowManager.updateViewLayout(bubble, bubbleParams);
                        if (searchBubble != null) {
                            placeSearchBubble();
                            windowManager.updateViewLayout(searchBubble, searchParams);
                        }
                    }
                    return true;
                case MotionEvent.ACTION_UP:
                    handler.removeCallbacks(longPress);
                    if (!dragging && !longPressed) {
                        if (projection == null) askForProjection(dictionary ? ACTION_DICTIONARY : ACTION_READ);
                        else if (dictionary) openDictionary();
                        else takeScreen();
                    }
                    return true;
                case MotionEvent.ACTION_CANCEL:
                    handler.removeCallbacks(longPress);
                    return true;
                default:
                    return false;
            }
        }
    }

    /** Hides the buttons (they must not be in the picture), takes the screen, and lets the person draw round a part. */
    private void takeScreen() {
        if (selection != null || bubble == null) return;
        setBubblesVisible(false);
        handler.postDelayed(() -> {
            Bitmap screen = screenBitmap();
            if (screen == null) {
                setBubblesVisible(true);
                return;
            }
            showSelection(screen);
        }, 250);
    }

    /** Takes the screen, without the buttons, and opens Yomisuba's dictionary over it to look up a word. */
    private void openDictionary() {
        if (selection != null || bubble == null) return;
        setBubblesVisible(false);
        handler.postDelayed(() -> {
            Bitmap screen = screenBitmap();
            setBubblesVisible(true);
            if (screen == null) return;
            new Thread(() -> {
                JSObject capture = new JSObject();
                capture.put("screen", jpeg(screen, 80));
                handler.post(() -> ScreenReaderPlugin.deliver(ScreenReaderService.this, capture, screen));
            }).start();
        }, 250);
    }

    private void showSelection(Bitmap screen) {
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        );
        params.gravity = Gravity.TOP | Gravity.START;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            params.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        selection = new SelectionView(this, screen);
        windowManager.addView(selection, params);
    }

    private void closeSelection() {
        if (selection != null) {
            try {
                windowManager.removeView(selection);
            } catch (Exception ignored) {
                // Already gone.
            }
            selection = null;
        }
        setBubblesVisible(true);
    }

    /** The part drawn round (in screen pixels), cut from the screen and handed to Yomisuba. */
    private void readPart(Bitmap screen, RectF region) {
        closeSelection();
        new Thread(() -> {
            float scaleX = screen.getWidth() / (float) screenWidth;
            float scaleY = screen.getHeight() / (float) screenHeight;
            int left = clamp(Math.round(region.left * scaleX), 0, screen.getWidth() - 1);
            int top = clamp(Math.round(region.top * scaleY), 0, screen.getHeight() - 1);
            int right = clamp(Math.round(region.right * scaleX), left + 1, screen.getWidth());
            int bottom = clamp(Math.round(region.bottom * scaleY), top + 1, screen.getHeight());
            Bitmap part = Bitmap.createBitmap(screen, left, top, right - left, bottom - top);
            JSObject capture = new JSObject();
            capture.put("screen", jpeg(screen, 80));
            capture.put("crop", jpeg(part, 92));
            capture.put("cropWidth", part.getWidth());
            capture.put("cropHeight", part.getHeight());
            part.recycle();
            // The screen stays, to cover the switch to Yomisuba until its page shows.
            handler.post(() -> ScreenReaderPlugin.deliver(ScreenReaderService.this, capture, screen));
        }).start();
    }

    private static int clamp(int value, int min, int max) {
        return Math.max(min, Math.min(max, value));
    }

    private static String jpeg(Bitmap bitmap, int quality) {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.JPEG, quality, bytes);
        return Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
    }

    /** Over the screen just taken: the person draws round a part, or cancels. */
    @SuppressLint("ViewConstructor")
    private class SelectionView extends View {
        private final Bitmap screen;
        private final Path path = new Path();
        private final Paint dim = new Paint();
        private final Paint line = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint hintBox = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint hintText = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint button = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint buttonText = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF cancelBox = new RectF();
        private final RectF drawn = new RectF();
        private boolean drawing;

        SelectionView(Context context, Bitmap screen) {
            super(context);
            this.screen = screen;
            dim.setColor(Color.argb(40, 0, 0, 0));
            line.setColor(Color.rgb(79, 70, 229));
            line.setStyle(Paint.Style.STROKE);
            line.setStrokeWidth(dp(3));
            line.setStrokeJoin(Paint.Join.ROUND);
            line.setStrokeCap(Paint.Cap.ROUND);
            line.setPathEffect(new DashPathEffect(new float[] { dp(8), dp(6) }, 0));
            fill.setColor(Color.argb(30, 99, 102, 241));
            fill.setStyle(Paint.Style.FILL);
            hintBox.setColor(Color.argb(220, 24, 24, 27));
            hintText.setColor(Color.WHITE);
            hintText.setTextSize(dp(13));
            hintText.setTextAlign(Paint.Align.CENTER);
            button.setColor(Color.WHITE);
            buttonText.setColor(Color.rgb(39, 39, 42));
            buttonText.setTextSize(dp(15));
            buttonText.setFakeBoldText(true);
            buttonText.setTextAlign(Paint.Align.CENTER);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            canvas.drawRect(0, 0, getWidth(), getHeight(), dim);
            if (!path.isEmpty()) {
                canvas.drawPath(path, fill);
                canvas.drawPath(path, line);
            }
            if (!hint.isEmpty()) {
                float width = Math.min(getWidth() - dp(32), hintText.measureText(hint) + dp(32));
                float top = dp(48);
                RectF box = new RectF((getWidth() - width) / 2, top, (getWidth() + width) / 2, top + dp(36));
                canvas.drawRoundRect(box, dp(18), dp(18), hintBox);
                Rect bounds = new Rect();
                hintText.getTextBounds(hint, 0, hint.length(), bounds);
                canvas.drawText(hint, getWidth() / 2f, box.centerY() + bounds.height() / 2f, hintText);
            }
            float width = buttonText.measureText(cancel) + dp(40);
            float bottom = getHeight() - dp(48);
            cancelBox.set((getWidth() - width) / 2, bottom - dp(44), (getWidth() + width) / 2, bottom);
            canvas.drawRoundRect(cancelBox, dp(22), dp(22), button);
            Rect bounds = new Rect();
            buttonText.getTextBounds(cancel, 0, cancel.length(), bounds);
            canvas.drawText(cancel, cancelBox.centerX(), cancelBox.centerY() + bounds.height() / 2f, buttonText);
        }

        @SuppressLint("ClickableViewAccessibility")
        @Override
        public boolean onTouchEvent(MotionEvent event) {
            float x = event.getX();
            float y = event.getY();
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    if (cancelBox.contains(x, y)) {
                        screen.recycle();
                        closeSelection();
                        return true;
                    }
                    path.reset();
                    path.moveTo(x, y);
                    drawn.set(event.getRawX(), event.getRawY(), event.getRawX(), event.getRawY());
                    drawing = true;
                    invalidate();
                    return true;
                case MotionEvent.ACTION_MOVE:
                    if (!drawing) return true;
                    path.lineTo(x, y);
                    drawn.union(event.getRawX(), event.getRawY());
                    invalidate();
                    return true;
                case MotionEvent.ACTION_UP:
                    if (!drawing) return true;
                    drawing = false;
                    // A tap, not an outline: wait for one.
                    if (drawn.width() < dp(16) && drawn.height() < dp(16)) {
                        path.reset();
                        invalidate();
                        return true;
                    }
                    RectF region = new RectF(drawn);
                    region.inset(-dp(4), -dp(4));
                    readPart(screen, region);
                    return true;
                case MotionEvent.ACTION_CANCEL:
                    drawing = false;
                    path.reset();
                    invalidate();
                    return true;
                default:
                    return false;
            }
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        paused = false;
        ScreenReaderTileService.refresh(this);
        handler.removeCallbacksAndMessages(null);
        if (windowManager != null) {
            if (selection != null) {
                try {
                    windowManager.removeView(selection);
                } catch (Exception ignored) {
                    // Already gone.
                }
                selection = null;
            }
            if (bubble != null) {
                try {
                    windowManager.removeView(bubble);
                } catch (Exception ignored) {
                    // Already gone.
                }
                bubble = null;
            }
            if (searchBubble != null) {
                try {
                    windowManager.removeView(searchBubble);
                } catch (Exception ignored) {
                    // Already gone.
                }
                searchBubble = null;
            }
        }
        MediaProjection recording = projection;
        releaseProjection();
        if (recording != null) recording.stop();
        projection = null;
        if (imageThread != null) imageThread.quitSafely();
        imageThread = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        super.onDestroy();
    }
}
