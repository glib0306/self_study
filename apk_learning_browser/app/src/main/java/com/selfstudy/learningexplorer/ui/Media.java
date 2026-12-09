package com.selfstudy.learningexplorer.ui;

import android.annotation.TargetApi;
import android.app.Activity;
import android.content.Context;
import android.media.MediaDataSource;
import android.media.MediaPlayer;
import android.os.Build;

import com.selfstudy.learningexplorer.data.Store;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;

/**
 * Plays course audio and video. Content is decrypted into memory; Android 6.0+
 * plays it straight from memory. Older Android versions and the video player
 * need a file: a temporary copy is written to the app's private cache (not
 * readable by other apps) and deleted when playback ends and on the next start.
 */
public final class Media {
    private static MediaPlayer player;

    private Media() {}

    /** Directory for temporary playback copies; emptied at start-up. */
    public static File tempDir(Context c) {
        File d = new File(c.getCacheDir(), "media");
        if (!d.isDirectory()) //noinspection ResultOfMethodCallIgnored
            d.mkdirs();
        return d;
    }

    public static void clearTemp(Context c) {
        File[] files = tempDir(c).listFiles();
        if (files != null) for (File f : files) //noinspection ResultOfMethodCallIgnored
            f.delete();
    }

    /** Writes a temporary private copy for players that need a file. */
    public static File tempCopy(Context c, byte[] data, String name) throws IOException {
        File f = new File(tempDir(c), System.nanoTime() + "-" + name.replaceAll("[^A-Za-z0-9._-]", "_"));
        try (FileOutputStream out = new FileOutputStream(f)) {
            out.write(data);
        }
        return f;
    }

    public static void stop() {
        if (player != null) {
            try {
                player.stop();
            } catch (IllegalStateException ignored) {
                // not started
            }
            player.release();
            player = null;
        }
    }

    /** Plays an audio asset of a course. */
    public static void play(final Activity a, final String courseId, final String assetId) {
        Ui.run(a, () -> Store.get(a).library.asset(courseId, assetId), data -> {
            stop();
            try {
                final MediaPlayer mp = new MediaPlayer();
                File temp = null;
                if (Build.VERSION.SDK_INT >= 23) setMemorySource(mp, data);
                else {
                    temp = tempCopy(a, data, assetId + ".audio");
                    mp.setDataSource(temp.getAbsolutePath());
                }
                final File toDelete = temp;
                mp.setOnCompletionListener(m -> {
                    m.release();
                    if (player == m) player = null;
                    if (toDelete != null) //noinspection ResultOfMethodCallIgnored
                        toDelete.delete();
                });
                mp.prepare();
                mp.start();
                player = mp;
            } catch (Exception e) {
                Ui.error(a, new IllegalStateException(T.t("This media file cannot be played on this device.")));
            }
        });
    }

    @TargetApi(23)
    private static void setMemorySource(MediaPlayer mp, final byte[] data) {
        mp.setDataSource(new MediaDataSource() {
            @Override
            public int readAt(long position, byte[] buffer, int offset, int size) {
                if (position >= data.length) return -1;
                int n = (int) Math.min(size, data.length - position);
                System.arraycopy(data, (int) position, buffer, offset, n);
                return n;
            }

            @Override
            public long getSize() {
                return data.length;
            }

            @Override
            public void close() {
                // memory only
            }
        });
    }
}
