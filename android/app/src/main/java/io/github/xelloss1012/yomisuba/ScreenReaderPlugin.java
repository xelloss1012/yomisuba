package io.github.xelloss1012.yomisuba;

import android.app.Activity;
import android.app.ActivityOptions;
import android.graphics.Bitmap;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Reading other apps: a floating button over them (ScreenReaderService) that takes the screen, lets the
 * person draw round a part, and brings Yomisuba to the front with that part to read.
 */
@CapacitorPlugin(name = "ScreenReader")
public class ScreenReaderPlugin extends Plugin {
    private static ScreenReaderPlugin instance;
    private static JSObject pending;
    /** The screen a capture was taken from, shown over Yomisuba while it switches to and from it. */
    static Bitmap cover;
    static final String EXTRA_COVER = "yomisuba.captureCover";
    private static final String PREFERENCES = "screen_reader";
    private static final String[][] LABELS = {
        { "hint", ScreenReaderService.EXTRA_HINT, "" },
        { "cancel", ScreenReaderService.EXTRA_CANCEL, "Cancel" },
        { "notificationTitle", ScreenReaderService.EXTRA_TITLE, "Yomisuba" },
        { "notificationText", ScreenReaderService.EXTRA_TEXT, "" },
        { "stop", ScreenReaderService.EXTRA_STOP, "Stop" },
    };

    /** Keeps the texts the button shows, in the app's language, for when it is turned on from the quick settings. */
    private static void saveLabels(Context context, PluginCall call) {
        SharedPreferences.Editor editor = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit();
        for (String[] label : LABELS) {
            String value = call.getString(label[0]);
            if (value != null && !value.isEmpty()) editor.putString(label[0], value);
        }
        editor.apply();
    }

    /** What starts the service: the screen recording Android allowed, and the texts last kept. */
    static Intent serviceIntent(Context context, int resultCode, Intent data, PluginCall call) {
        if (call != null) saveLabels(context, call);
        SharedPreferences preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
        Intent service = new Intent(context, ScreenReaderService.class);
        service.putExtra(ScreenReaderService.EXTRA_RESULT_CODE, resultCode);
        service.putExtra(ScreenReaderService.EXTRA_RESULT_DATA, data);
        for (String[] label : LABELS) service.putExtra(label[1], preferences.getString(label[0], label[2]));
        return service;
    }

    @Override
    public void load() {
        instance = this;
    }

    private boolean overlayAllowed() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(getContext());
    }

    private JSObject currentStatus() {
        JSObject result = new JSObject();
        result.put("overlayAllowed", overlayAllowed());
        result.put("running", ScreenReaderService.isRunning());
        return result;
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(currentStatus());
    }

    /** Android's page where Yomisuba is let show its button over other apps. */
    @PluginMethod
    public void requestOverlayPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            Intent intent = new Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:" + getContext().getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        }
        call.resolve();
    }

    /** Asks Android to let Yomisuba take the screen, then shows the button. */
    @PluginMethod
    public void start(PluginCall call) {
        if (!overlayAllowed()) {
            call.reject("overlay");
            return;
        }
        if (ScreenReaderService.isRunning()) {
            call.resolve(currentStatus());
            return;
        }
        MediaProjectionManager manager =
            (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (manager == null) {
            call.reject("unavailable");
            return;
        }
        startActivityForResult(call, manager.createScreenCaptureIntent(), "onProjectionResult");
    }

    @ActivityCallback
    private void onProjectionResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("denied");
            return;
        }
        Intent service = serviceIntent(getContext(), result.getResultCode(), result.getData(), call);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getContext().startForegroundService(service);
        } else {
            getContext().startService(service);
        }
        JSObject status = currentStatus();
        status.put("running", true);
        call.resolve(status);
    }

    /** The texts in the app's language, kept for when the button is turned on from the quick settings. */
    @PluginMethod
    public void setLabels(PluginCall call) {
        saveLabels(getContext(), call);
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), ScreenReaderService.class));
        JSObject status = currentStatus();
        status.put("running", false);
        call.resolve(status);
    }

    /** The capture waiting to be read, once: {screen, crop, cropWidth, cropHeight} (JPEG, base64). */
    @PluginMethod
    public void getPending(PluginCall call) {
        JSObject result = pending == null ? new JSObject() : pending;
        pending = null;
        call.resolve(result);
    }

    /** Back to the app the screen was taken from, without an animation: Yomisuba's task goes behind it. */
    @PluginMethod
    @SuppressWarnings("deprecation")
    public void finish(PluginCall call) {
        Activity activity = getActivity();
        if (activity != null) {
            activity.moveTaskToBack(true);
            activity.overridePendingTransition(0, 0);
        }
        call.resolve();
    }

    /** The page of a capture shows: the screen that covered the switch to Yomisuba goes. */
    @PluginMethod
    public void captureShown(PluginCall call) {
        Activity activity = getActivity();
        if (activity instanceof MainActivity) ((MainActivity) activity).hideCaptureCover();
        call.resolve();
    }

    /** Whether a capture waits to be read (Yomisuba started for it: the last book is not opened then). */
    @PluginMethod
    public void hasPending(PluginCall call) {
        JSObject result = new JSObject();
        result.put("pending", pending != null);
        call.resolve(result);
    }

    /**
     * From the service: a part of the screen to read. Yomisuba comes to the front to read it, without an
     * animation and covered by that same screen, so that the other app seems to stay.
     */
    static void deliver(Context context, JSObject capture, Bitmap screen) {
        pending = capture;
        Bitmap previous = cover;
        cover = screen;
        if (previous != null && previous != screen) previous.recycle();
        Intent open = new Intent(context, MainActivity.class);
        open.putExtra(EXTRA_COVER, true);
        open.addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
                | Intent.FLAG_ACTIVITY_NO_ANIMATION
        );
        context.startActivity(open, ActivityOptions.makeCustomAnimation(context, 0, 0).toBundle());
        if (instance != null) instance.notifyListeners("capture", new JSObject(), true);
    }
}
