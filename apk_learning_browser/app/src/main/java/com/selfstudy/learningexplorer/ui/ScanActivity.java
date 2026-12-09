package com.selfstudy.learningexplorer.ui;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.google.android.material.button.MaterialButton;
import com.selfstudy.learningexplorer.R;

/** Scans a license QR code with the camera and returns its text (EXTRA_TEXT). */
public final class ScanActivity extends AppCompatActivity {
    public static final String EXTRA_TEXT = "text";
    private static final int REQ_CAMERA = 8;

    private CameraView camera;
    private TextView status;
    private boolean done;
    /** True between onResume and onPause: the scan loop must not keep running in the background. */
    private boolean running;
    private final Runnable loop = this::scanOnce;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        camera = new CameraView(this);
        root.addView(camera, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        View frame = new View(this);
        frame.setBackgroundResource(R.drawable.scan_frame);
        root.addView(frame, new FrameLayout.LayoutParams(Ui.dp(this, 250), Ui.dp(this, 250), Gravity.CENTER));
        LinearLayout bottom = new LinearLayout(this);
        bottom.setOrientation(LinearLayout.VERTICAL);
        bottom.setBackgroundColor(0xCC0B1220);
        int p = Ui.dp(this, 16);
        bottom.setPadding(p, p, p, p);
        bottom.addView(Ui.text(this, T.t("Scan license QR code"), 18, Color.WHITE, true));
        status = Ui.text(this, T.t("Hold the license QR code in front of the camera."), 14, 0xFFD6E2FF, false);
        status.setPadding(0, Ui.dp(this, 6), 0, Ui.dp(this, 10));
        bottom.addView(status);
        MaterialButton cancel = new MaterialButton(this, null, R.attr.leOutlinedButtonStyle);
        cancel.setText(T.t("Cancel"));
        cancel.setTextColor(Color.WHITE);
        cancel.setOnClickListener(v -> finish());
        bottom.addView(cancel);
        root.addView(bottom, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM));
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 23 && ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED)
            ActivityCompat.requestPermissions(this, new String[] {Manifest.permission.CAMERA}, REQ_CAMERA);
    }

    private boolean allowed() {
        return Build.VERSION.SDK_INT < 23 || ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (allowed()) begin();
    }

    private void begin() {
        // Called from onResume and after the permission answer (which also resumes): one loop only.
        Ui.removeCallbacks(loop);
        if (!camera.start(false)) {
            status.setText(T.t("No camera is available on this device."));
            return;
        }
        running = true;
        Ui.postDelayed(loop, 600);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == REQ_CAMERA && results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) begin();
        else status.setText(T.t("Camera access was denied. Open the QR image or paste the license code instead."));
    }

    private void scanOnce() {
        if (done || !running) return;
        // Watchdog: a frame requested before the preview runs never arrives.
        Ui.postDelayed(loop, 1500);
        camera.grab((data, w, h, rotation) -> Ui.run(this, () -> {
            Ui.removeCallbacks(loop);
            String t = Qr.fromFrame(data, w, h);
            return t == null ? "" : t;
        }, text -> {
            if (done) return;
            if (!text.isEmpty()) {
                done = true;
                setResult(RESULT_OK, new Intent().putExtra(EXTRA_TEXT, text));
                finish();
            } else if (running) Ui.postDelayed(loop, 250);
        }));
    }

    @Override
    protected void onPause() {
        super.onPause();
        running = false;
        Ui.removeCallbacks(loop);
        camera.stop();
    }
}
