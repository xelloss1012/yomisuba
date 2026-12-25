package io.github.xelloss1012.yomisuba;

import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.service.quicksettings.Tile;
import android.service.quicksettings.TileService;

/**
 * Yomisuba's tile in Android's quick settings: it shows the floating button that reads other apps, or
 * takes it away. Turning it on still goes through Android's own question about recording the screen.
 */
public class ScreenReaderTileService extends TileService {

    /** Asks Android to redraw the tile (the button was turned on or off from elsewhere). */
    static void refresh(Context context) {
        try {
            TileService.requestListeningState(context, new ComponentName(context, ScreenReaderTileService.class));
        } catch (Exception ignored) {
            // The tile is not added: nothing to redraw.
        }
    }

    @Override
    public void onStartListening() {
        super.onStartListening();
        showState();
    }

    private void showState() {
        Tile tile = getQsTile();
        if (tile == null) return;
        tile.setState(ScreenReaderService.isRunning() ? Tile.STATE_ACTIVE : Tile.STATE_INACTIVE);
        tile.updateTile();
    }

    @Override
    public void onClick() {
        super.onClick();
        if (ScreenReaderService.isRunning()) {
            stopService(new Intent(this, ScreenReaderService.class));
            showState();
            return;
        }
        Intent next;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {
            // First Android must let Yomisuba show its button over other apps.
            next = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()));
        } else {
            next = new Intent(this, ProjectionRequestActivity.class);
        }
        next.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        openAndCollapse(next);
    }

    @SuppressWarnings("deprecation")
    private void openAndCollapse(Intent intent) {
        if (Build.VERSION.SDK_INT >= 34) {
            PendingIntent pending = PendingIntent.getActivity(
                this,
                0,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            startActivityAndCollapse(pending);
        } else {
            startActivityAndCollapse(intent);
        }
    }
}
