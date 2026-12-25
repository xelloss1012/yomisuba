package io.github.xelloss1012.yomisuba;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;

/**
 * An invisible step, from the quick settings tile: Android's question about recording the screen, then the
 * floating button, with the texts the app last left for it (in its language).
 */
public class ProjectionRequestActivity extends Activity {
    private static final int REQUEST_PROJECTION = 1;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        MediaProjectionManager manager = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        // Not again when the button already records; again when Android stopped its recording.
        if (manager == null || (ScreenReaderService.isRunning() && !ScreenReaderService.needsProjection())) {
            finish();
            return;
        }
        startActivityForResult(manager.createScreenCaptureIntent(), REQUEST_PROJECTION);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_PROJECTION && resultCode == RESULT_OK && data != null) {
            Intent service = ScreenReaderPlugin.serviceIntent(this, resultCode, data, null);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(service);
            } else {
                startService(service);
            }
        }
        finish();
        overridePendingTransition(0, 0);
    }
}
