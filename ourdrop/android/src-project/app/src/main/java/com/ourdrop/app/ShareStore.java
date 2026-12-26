package com.ourdrop.app;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/**
 * v61: staging area for files handed to OurDrop through the Android
 * share sheet. ShareActivity copies each shared file into the app's
 * private files dir under a random token ("<token>.part" while the
 * copy runs, renamed to "<token>.bin" on commit) and records
 * {token, name, size} in index.json. The dashboard then lists the
 * staged files through the WebView bridge (listSharedFiles), fetches
 * each one from the /__odshare/<token> intercept, and acks it
 * (ackSharedFile) once the PC has it, which deletes the staged copy.
 */
public final class ShareStore {

    private static final String DIR_NAME = "od_shares";
    private static final String INDEX_NAME = "index.json";
    private static final Object LOCK = new Object();

    private ShareStore() {
    }

    private static File dir(Context ctx) {
        File d = new File(ctx.getFilesDir(), DIR_NAME);
        if (!d.isDirectory()) d.mkdirs();
        return d;
    }

    private static File indexFile(Context ctx) {
        return new File(dir(ctx), INDEX_NAME);
    }

    private static File binFile(Context ctx, String token) {
        return new File(dir(ctx), token + ".bin");
    }

    public static File tempFileFor(Context ctx, String token) {
        return new File(dir(ctx), token + ".part");
    }

    public static String newToken() {
        return UUID.randomUUID().toString();
    }

    private static JSONArray readIndexLocked(Context ctx) {
        File f = indexFile(ctx);
        if (!f.isFile()) return new JSONArray();
        try {
            int len = (int) f.length();
            byte[] buf = new byte[len];
            int off = 0;
            try (FileInputStream in = new FileInputStream(f)) {
                while (off < len) {
                    int read = in.read(buf, off, len - off);
                    if (read <= 0) break;
                    off += read;
                }
            }
            if (off == 0) return new JSONArray();
            return new JSONArray(new String(buf, 0, off, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private static void writeIndexLocked(Context ctx, JSONArray index) {
        try (FileOutputStream out = new FileOutputStream(indexFile(ctx))) {
            out.write(index.toString().getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (Exception ignored) {
        }
    }

    /** Move a finished .part copy into place and index it. */
    public static boolean commit(Context ctx, String token, String name, long size) {
        synchronized (LOCK) {
            File tmp = tempFileFor(ctx, token);
            File bin = binFile(ctx, token);
            if (!tmp.isFile()) return false;
            if (bin.exists()) bin.delete();
            if (!tmp.renameTo(bin)) return false;
            try {
                JSONArray index = readIndexLocked(ctx);
                JSONObject entry = new JSONObject();
                entry.put("token", token);
                entry.put("name", name);
                entry.put("size", size);
                index.put(entry);
                writeIndexLocked(ctx, index);
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }

    public static void discardTemp(Context ctx, String token) {
        synchronized (LOCK) {
            File tmp = tempFileFor(ctx, token);
            if (tmp.exists()) tmp.delete();
        }
    }

    /** Index entries whose staged file is still on disk. */
    public static JSONArray list(Context ctx) {
        synchronized (LOCK) {
            JSONArray index = readIndexLocked(ctx);
            JSONArray out = new JSONArray();
            for (int i = 0; i < index.length(); i++) {
                JSONObject entry = index.optJSONObject(i);
                if (entry == null) continue;
                String token = entry.optString("token", "");
                if (!token.isEmpty() && binFile(ctx, token).isFile()) {
                    out.put(entry);
                }
            }
            return out;
        }
    }

    public static boolean hasPending(Context ctx) {
        return list(ctx).length() > 0;
    }

    public static File fileFor(Context ctx, String token) {
        if (token == null || token.isEmpty()
                || token.contains("/") || token.contains("..")) {
            return null;
        }
        File bin = binFile(ctx, token);
        return bin.isFile() ? bin : null;
    }

    /** Drop a staged file and its index entry (dashboard ack). */
    public static void remove(Context ctx, String token) {
        synchronized (LOCK) {
            if (token == null || token.isEmpty()) return;
            File bin = binFile(ctx, token);
            if (bin.exists()) bin.delete();
            File tmp = tempFileFor(ctx, token);
            if (tmp.exists()) tmp.delete();
            JSONArray index = readIndexLocked(ctx);
            JSONArray kept = new JSONArray();
            for (int i = 0; i < index.length(); i++) {
                JSONObject entry = index.optJSONObject(i);
                if (entry != null && !token.equals(entry.optString("token", ""))) {
                    kept.put(entry);
                }
            }
            writeIndexLocked(ctx, kept);
        }
    }
}
