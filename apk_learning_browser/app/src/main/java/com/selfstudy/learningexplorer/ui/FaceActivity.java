package com.selfstudy.learningexplorer.ui;

import android.Manifest;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.CheckBox;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.google.android.material.button.MaterialButton;
import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.core.FaceMatch;
import com.selfstudy.learningexplorer.core.UserException;
import com.selfstudy.learningexplorer.data.Store;

import org.json.JSONArray;

import java.util.ArrayList;
import java.util.List;

/**
 * Face sign-in and face enrollment (SRS 6.2). Enrollment asks for explicit
 * consent first and takes several pictures whose descriptors are averaged;
 * only the encrypted numeric template is stored. Camera pictures are analysed
 * in memory on this device and never saved or sent anywhere.
 */
public final class FaceActivity extends AppCompatActivity implements FaceEngine.Listener {
    public static final String EXTRA_MODE = "mode";
    public static final String EXTRA_USERNAME = "username";
    public static final String MODE_LOGIN = "login";
    public static final String MODE_ENROLL = "enroll";
    private static final int REQ_CAMERA = 7;
    private static final int MAX_LOGIN_TRIES = 8;

    private Store store;
    private String mode;
    private String username;
    private CameraView camera;
    private FaceEngine engine;
    private TextView status;
    private MaterialButton capture;
    private final List<double[]> samples = new ArrayList<>();
    private int request;
    private int loginTries;
    private boolean busy;
    private boolean finished;
    /** A frame requested before the preview runs never arrives: try again. */
    private final Runnable frameWatchdog = () -> {
        busy = false;
        retry();
    };

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = Store.get(this);
        mode = getIntent().getStringExtra(EXTRA_MODE);
        username = getIntent().getStringExtra(EXTRA_USERNAME);
        if (!FaceEngine.supported()) {
            Ui.info(this, "Face sign-in", T.t("Face recognition needs Android 5.0 or newer. Use your password on this device."));
            getWindow().getDecorView().postDelayed(this::finish, 4000);
            return;
        }
        if (MODE_ENROLL.equals(mode)) showConsent();
        else showCamera();
    }

    /* ---------------- consent (enrollment only) ---------------- */

    private void showConsent() {
        ScrollView scroll = new ScrollView(this);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        int p = Ui.dp(this, 20);
        box.setPadding(p, p, p, p);
        scroll.addView(box);
        box.addView(Ui.text(this, T.t("Set up face sign-in"), 22, Ui.color(this, R.color.textPrimary), true));
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackgroundResource(R.drawable.bg_offline_card);
        card.setPadding(p, p, p, p);
        card.addView(Ui.text(this, T.t("How your face data is used"), 16, Ui.color(this, R.color.textPrimary), true));
        String[] lines = {
            "The camera picture is analysed on this computer only and is never saved or sent anywhere.",
            "Only a numeric face template is stored, encrypted with your Windows account.",
            "It is used only to sign you in to Learning Explorer.",
            "You can delete it at any time in Settings > Security; password sign-in always remains available.",
            "Face sign-in has no liveness check, so a photo of you might be accepted. Keep your password private."
        };
        String[] android = {
            "The camera picture is analysed on this device only and is never saved or sent anywhere.",
            "Only a numeric face template is stored, encrypted with this device's secure storage.",
            lines[2], lines[3], lines[4]
        };
        for (String l : android) {
            TextView t = Ui.text(this, "•  " + T.t(l), 14, Ui.color(this, R.color.textPrimary), false);
            t.setPadding(0, Ui.dp(this, 6), 0, 0);
            card.addView(t);
        }
        box.addView(card, Ui.lpMargins(this, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 14, 0, 0));
        final CheckBox agree = new CheckBox(this);
        agree.setText(T.t("I agree that Learning Explorer stores an encrypted face template on this device to sign me in."));
        box.addView(agree, Ui.lpMargins(this, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 14, 0, 0));
        final MaterialButton go = new MaterialButton(this);
        go.setText(T.t("Continue"));
        go.setEnabled(false);
        agree.setOnCheckedChangeListener((b, checked) -> go.setEnabled(checked));
        go.setOnClickListener(v -> showCamera());
        box.addView(go, Ui.lpMargins(this, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 14, 0, 0));
        MaterialButton skip = new MaterialButton(this, null, R.attr.borderlessButtonStyle);
        skip.setText(T.t("Skip for now"));
        skip.setOnClickListener(v -> finish());
        box.addView(skip);
        setContentView(scroll);
    }

    /* ---------------- camera ---------------- */

    private void showCamera() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        camera = new CameraView(this);
        root.addView(camera, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        View guide = new View(this);
        guide.setBackgroundResource(R.drawable.face_guide);
        FrameLayout.LayoutParams gl = new FrameLayout.LayoutParams(Ui.dp(this, 220), Ui.dp(this, 280), Gravity.CENTER);
        root.addView(guide, gl);
        LinearLayout bottom = new LinearLayout(this);
        bottom.setOrientation(LinearLayout.VERTICAL);
        bottom.setBackgroundColor(0xCC0B1220);
        int p = Ui.dp(this, 16);
        bottom.setPadding(p, p, p, p);
        TextView title = Ui.text(this, T.t(MODE_ENROLL.equals(mode) ? "Set up face sign-in" : "Face sign-in"), 18, Color.WHITE, true);
        bottom.addView(title);
        status = Ui.text(this, T.t("Loading face recognition..."), 14, 0xFFD6E2FF, false);
        status.setPadding(0, Ui.dp(this, 6), 0, Ui.dp(this, 10));
        bottom.addView(status);
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        MaterialButton cancel = new MaterialButton(this, null, R.attr.leOutlinedButtonStyle);
        cancel.setText(T.t(MODE_ENROLL.equals(mode) ? "Cancel" : "Use password"));
        cancel.setTextColor(Color.WHITE);
        cancel.setOnClickListener(v -> finish());
        row.addView(cancel, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        if (MODE_ENROLL.equals(mode)) {
            capture = new MaterialButton(this);
            capture.setEnabled(false);
            updateCaptureLabel();
            capture.setOnClickListener(v -> grab());
            LinearLayout.LayoutParams cl = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
            cl.leftMargin = Ui.dp(this, 10);
            row.addView(capture, cl);
        }
        bottom.addView(row);
        root.addView(bottom, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM));
        setContentView(root);
        engine = new FaceEngine(this, this);
        if (Build.VERSION.SDK_INT >= 23 && ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED)
            ActivityCompat.requestPermissions(this, new String[] {Manifest.permission.CAMERA}, REQ_CAMERA);
        else openCamera();
    }

    private void updateCaptureLabel() {
        if (capture != null) capture.setText(T.t("Capture") + " (" + samples.size() + "/" + FaceMatch.ENROLL_SAMPLES + ")");
    }

    private void openCamera() {
        if (!camera.start(true)) status.setText(T.t("No camera is available on this device."));
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != REQ_CAMERA) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) openCamera();
        else status.setText(T.t("Camera access was denied. Allow the camera for Learning Explorer in the Android settings, or use your password."));
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (camera != null && engine != null && (Build.VERSION.SDK_INT < 23 || ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED))
            openCamera();
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (camera != null) camera.stop();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        Ui.removeCallbacks(frameWatchdog);
        if (engine != null) engine.destroy();
    }

    /* ---------------- recognition ---------------- */

    @Override
    public void onReady() {
        status.setText(T.t(MODE_ENROLL.equals(mode) ? "Look straight at the camera. {n} pictures are taken; move your head slightly between them." : "Looking for your face...", "n", FaceMatch.ENROLL_SAMPLES));
        if (capture != null) capture.setEnabled(true);
        if (MODE_LOGIN.equals(mode)) getWindow().getDecorView().postDelayed(this::grab, 800);
    }

    private void grab() {
        if (busy || finished || camera == null || engine == null || !engine.isReady()) return;
        busy = true;
        if (capture != null) capture.setEnabled(false);
        Ui.postDelayed(frameWatchdog, 2500);
        camera.grab((data, w, h, rotation) -> {
            Ui.removeCallbacks(frameWatchdog);
            final boolean mirror = camera.isFront();
            Ui.run(this, () -> CameraView.toJpeg(data, w, h, rotation, mirror, 720), jpeg -> engine.detect(++request, jpeg));
        });
    }

    @Override
    public void onFaces(int requestId, JSONArray faces, int width) {
        busy = false;
        double[] d;
        try {
            d = FaceEngine.single(faces, width);
        } catch (UserException e) {
            status.setText(Ui.message(e));
            retry();
            return;
        }
        if (MODE_ENROLL.equals(mode)) {
            samples.add(d);
            updateCaptureLabel();
            if (samples.size() < FaceMatch.ENROLL_SAMPLES) {
                capture.setEnabled(true);
                status.setText(T.t("Picture {i} of {n} taken. Move your head slightly and capture again.", "i", samples.size(), "n", FaceMatch.ENROLL_SAMPLES));
                return;
            }
            final double[][] all = samples.toArray(new double[0][]);
            Ui.run(this, () -> store.accounts.enrollFace(all, true), s -> {
                finished = true;
                Ui.toast(this, T.t("Face sign-in is set up."));
                setResult(RESULT_OK);
                finish();
            });
            samples.clear();
            updateCaptureLabel();
            capture.setEnabled(true);
            return;
        }
        loginTries++;
        final double[] descriptor = d;
        busy = true;
        Ui.run(this, () -> {
            try {
                return store.accounts.faceLogin(username, descriptor);
            } catch (UserException e) {
                Ui.post(() -> {
                    busy = false;
                    status.setText(Ui.message(e));
                    if (!e.getMessage().startsWith("Too many") && !e.getMessage().contains("not set up") && !e.getMessage().contains("turned off")) retry();
                });
                return null;
            }
        }, s -> {
            if (s == null) return;
            finished = true;
            setResult(RESULT_OK);
            finish();
        });
    }

    private void retry() {
        if (MODE_ENROLL.equals(mode)) {
            if (capture != null) capture.setEnabled(true);
            return;
        }
        if (loginTries >= MAX_LOGIN_TRIES) {
            status.setText(T.t("Face not recognised. Try again or sign in with your password."));
            return;
        }
        getWindow().getDecorView().postDelayed(this::grab, 900);
    }

    @Override
    public void onError(int requestId, String message) {
        busy = false;
        status.setText(T.t(message));
        if (requestId >= 0) retry();
    }
}
