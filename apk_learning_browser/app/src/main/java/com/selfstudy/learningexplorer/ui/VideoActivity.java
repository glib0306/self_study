package com.selfstudy.learningexplorer.ui;

import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.FrameLayout;
import android.widget.MediaController;
import android.widget.VideoView;

import androidx.appcompat.app.AppCompatActivity;

import com.selfstudy.learningexplorer.data.Store;

import java.io.File;

/** Plays a course video from a temporary private copy that is deleted when the player closes. */
public final class VideoActivity extends AppCompatActivity {
    public static final String EXTRA_COURSE = "courseId";
    public static final String EXTRA_ASSET = "assetId";
    private File temp;
    private VideoView video;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        video = new VideoView(this);
        root.addView(video, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        setContentView(root);
        final String courseId = getIntent().getStringExtra(EXTRA_COURSE);
        final String assetId = getIntent().getStringExtra(EXTRA_ASSET);
        if (Store.get(this).student() == null) {
            finish();
            return;
        }
        // Decrypting a video takes a moment: a spinner instead of a black screen; a failure closes the player.
        final android.view.View spin = Ui.spinner(this);
        root.addView(spin, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        final Throwable[] failure = new Throwable[1];
        Ui.run(this, () -> {
            try {
                return Media.tempCopy(this, Store.get(this).library.asset(courseId, assetId), assetId + ".video");
            } catch (Throwable e) {
                failure[0] = e;
                return null;
            }
        }, f -> {
            root.removeView(spin);
            if (f == null) {
                Ui.errorAndFinish(this, failure[0]);
                return;
            }
            temp = f;
            MediaController mc = new MediaController(this);
            mc.setAnchorView(video);
            video.setMediaController(mc);
            video.setVideoURI(Uri.fromFile(f));
            video.setOnErrorListener((mp, what, extra) -> {
                Ui.info(this, "Error", T.t("This media file cannot be played on this device."));
                return true;
            });
            video.start();
        });
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (video != null) video.stopPlayback();
        if (temp != null) //noinspection ResultOfMethodCallIgnored
            temp.delete();
    }
}
