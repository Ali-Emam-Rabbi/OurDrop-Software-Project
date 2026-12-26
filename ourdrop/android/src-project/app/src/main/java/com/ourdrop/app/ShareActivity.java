package com.ourdrop.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * v61: Android share-sheet target. Another app shares one or more
 * files to OurDrop (ACTION_SEND / ACTION_SEND_MULTIPLE, any type);
 * each file is copied into ShareStore staging with a progress bar,
 * then the dashboard opens and pushes the staged files to the PC
 * (WebViewActivity.maybePushSharedFiles). Staging first means the
 * sending app's URI grants only have to live for the copy, not for
 * the whole transfer.
 */
public class ShareActivity extends Activity {

    private TextView tvName;
    private ProgressBar bar;
    private volatile boolean destroyed = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_share);
        tvName = findViewById(R.id.shareName);
        bar = findViewById(R.id.shareProgress);
        final List<Uri> uris = collectUris(getIntent());
        if (uris.isEmpty()) {
            Toast.makeText(this, "Nothing to share", Toast.LENGTH_SHORT).show();
            finish();
        } else {
            new Thread(() -> stageAll(uris)).start();
        }
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        super.onDestroy();
    }

    private List<Uri> collectUris(Intent intent) {
        List<Uri> uris = new ArrayList<>();
        if (intent == null) return uris;
        String action = intent.getAction();
        if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> streams = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (streams != null) {
                for (Uri uri : streams) {
                    if (uri != null) uris.add(uri);
                }
            }
        } else if (Intent.ACTION_SEND.equals(action)) {
            Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri != null) uris.add(uri);
        }
        if (uris.isEmpty()) {
            ClipData clip = intent.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri uri = clip.getItemAt(i).getUri();
                    if (uri != null) uris.add(uri);
                }
            }
        }
        return uris;
    }

    private void stageAll(final List<Uri> uris) {
        ContentResolver cr = getContentResolver();
        long[] sizes = new long[uris.size()];
        long total = 0;
        boolean knownTotal = true;
        for (int i = 0; i < uris.size(); i++) {
            sizes[i] = querySize(cr, uris.get(i));
            if (sizes[i] < 0) knownTotal = false;
            else total += sizes[i];
        }
        if (!knownTotal) {
            // No reliable total — the bar cannot show a percentage.
            runOnUiThread(() -> {
                if (bar != null) bar.setIndeterminate(true);
            });
        }
        int staged = 0;
        int failed = 0;
        long doneBefore = 0;
        for (int i = 0; i < uris.size(); i++) {
            Uri uri = uris.get(i);
            String name = queryName(cr, uri);
            final String label = uris.size() > 1
                    ? name + "  (" + (i + 1) + " of " + uris.size() + ")"
                    : name;
            runOnUiThread(() -> {
                if (tvName != null) tvName.setText(label);
            });
            String token = ShareStore.newToken();
            long copied = copyOne(cr, uri, ShareStore.tempFileFor(this, token),
                    doneBefore, knownTotal ? total : -1);
            if (copied >= 0 && ShareStore.commit(this, token, name, copied)) {
                staged++;
                doneBefore += copied;
            } else {
                ShareStore.discardTemp(this, token);
                failed++;
                if (sizes[i] > 0) doneBefore += sizes[i];
            }
            if (destroyed) return;
        }
        final int stagedCount = staged;
        final int failedCount = failed;
        runOnUiThread(() -> {
            if (destroyed) return;
            if (stagedCount == 0) {
                Toast.makeText(this,
                        "Couldn't read the shared file" + (uris.size() <= 1 ? "" : "s"),
                        Toast.LENGTH_LONG).show();
                finish();
            } else {
                if (failedCount > 0) {
                    Toast.makeText(this,
                            failedCount + " shared file" + (failedCount == 1 ? "" : "s")
                                    + " couldn't be read and "
                                    + (failedCount == 1 ? "was" : "were") + " skipped",
                            Toast.LENGTH_LONG).show();
                }
                startActivity(new Intent(this, WebViewActivity.class));
                finish();
            }
        });
    }

    /**
     * Copy one shared file into its .part staging file, reporting
     * overall progress (doneBefore + this file) against the total.
     * Returns the byte count, or -1 on any failure.
     */
    private long copyOne(ContentResolver cr, Uri uri, File tmp,
                         long doneBefore, long total) {
        try (InputStream in = cr.openInputStream(uri);
             FileOutputStream out = new FileOutputStream(tmp)) {
            if (in == null) return -1;
            byte[] buf = new byte[65536];
            long copied = 0;
            long lastUiAt = 0;
            int read;
            while ((read = in.read(buf)) > 0) {
                out.write(buf, 0, read);
                copied += read;
                if (total > 0) {
                    long now = System.currentTimeMillis();
                    if (now - lastUiAt > 120) {
                        final int pct = (int) Math.min(100,
                                (doneBefore + copied) * 100 / total);
                        runOnUiThread(() -> {
                            if (bar != null) bar.setProgress(pct);
                        });
                        lastUiAt = now;
                    }
                }
                if (destroyed) return -1;
            }
            out.flush();
            return copied;
        } catch (Exception e) {
            return -1;
        }
    }

    private String queryName(ContentResolver cr, Uri uri) {
        String name = null;
        try (Cursor c = cr.query(uri, new String[]{"_display_name"}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex("_display_name");
                if (idx >= 0) name = c.getString(idx);
            }
        } catch (Exception ignored) {
        }
        if (name == null || name.trim().isEmpty()) {
            String segment = uri.getLastPathSegment();
            if (segment != null) {
                int slash = segment.lastIndexOf('/');
                if (slash >= 0) segment = segment.substring(slash + 1);
                name = segment;
            }
        }
        if (name == null) name = "";
        String clean = name.replace('/', ' ').replace('\\', ' ').trim();
        return clean.isEmpty() ? "shared-file" : clean;
    }

    private long querySize(ContentResolver cr, Uri uri) {
        try (Cursor c = cr.query(uri, new String[]{"_size"}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex("_size");
                if (idx >= 0 && !c.isNull(idx)) return c.getLong(idx);
            }
        } catch (Exception ignored) {
        }
        return -1;
    }
}
