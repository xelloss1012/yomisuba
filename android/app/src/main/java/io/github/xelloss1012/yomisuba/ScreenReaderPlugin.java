package io.github.xelloss1012.yomisuba;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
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
        Intent service = new Intent(getContext(), ScreenReaderService.class);
        service.putExtra(ScreenReaderService.EXTRA_RESULT_CODE, result.getResultCode());
        service.putExtra(ScreenReaderService.EXTRA_RESULT_DATA, result.getData());
        service.putExtra(ScreenReaderService.EXTRA_HINT, call.getString("hint", ""));
        service.putExtra(ScreenReaderService.EXTRA_CANCEL, call.getString("cancel", "Cancel"));
        service.putExtra(ScreenReaderService.EXTRA_TITLE, call.getString("notificationTitle", "Yomisuba"));
        service.putExtra(ScreenReaderService.EXTRA_TEXT, call.getString("notificationText", ""));
        service.putExtra(ScreenReaderService.EXTRA_STOP, call.getString("stop", "Stop"));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getContext().startForegroundService(service);
        } else {
            getContext().startService(service);
        }
        JSObject status = currentStatus();
        status.put("running", true);
        call.resolve(status);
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

    /** Back to the app the screen was taken from: Yomisuba's task goes behind it. */
    @PluginMethod
    public void finish(PluginCall call) {
        Activity activity = getActivity();
        if (activity != null) activity.moveTaskToBack(true);
        call.resolve();
    }

    /** From the service: a part of the screen to read. Yomisuba comes to the front to read it. */
    static void deliver(Context context, JSObject capture) {
        pending = capture;
        Intent open = new Intent(context, MainActivity.class);
        open.addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
        );
        context.startActivity(open);
        if (instance != null) instance.notifyListeners("capture", new JSObject(), true);
    }
}
