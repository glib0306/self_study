package com.selfstudy.learningexplorer.ui;

import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageFormat;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.graphics.YuvImage;
import android.hardware.Camera;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.ViewGroup;
import android.widget.FrameLayout;

import java.io.ByteArrayOutputStream;
import java.util.List;

/**
 * Camera preview for face capture and QR scanning, using android.hardware.Camera
 * so it works from Android 4.1 on. Frames are delivered on request and never
 * stored: callers analyse them in memory.
 */
@SuppressWarnings("deprecation")
public final class CameraView extends FrameLayout implements SurfaceHolder.Callback {
    public interface FrameCallback {
        /** NV21 frame data with its size and the rotation needed to make it upright. */
        void onFrame(byte[] nv21, int width, int height, int rotation);
    }

    private final SurfaceView surface;
    private Camera camera;
    private int cameraId = -1;
    private int rotation;
    private boolean front;
    private boolean surfaceReady;
    private boolean wantOpen;
    private int previewW;
    private int previewH;

    public CameraView(Context c) {
        super(c);
        surface = new SurfaceView(c);
        addView(surface, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        surface.getHolder().addCallback(this);
        //noinspection deprecation
        surface.getHolder().setType(SurfaceHolder.SURFACE_TYPE_PUSH_BUFFERS);
    }

    /** Opens the front camera (face) or the back camera (QR); returns false when there is none. */
    public boolean start(boolean useFront) {
        front = useFront;
        wantOpen = true;
        if (camera != null) return true;
        int n = Camera.getNumberOfCameras();
        Camera.CameraInfo info = new Camera.CameraInfo();
        for (int i = 0; i < n; i++) {
            Camera.getCameraInfo(i, info);
            if ((info.facing == Camera.CameraInfo.CAMERA_FACING_FRONT) == useFront) {
                cameraId = i;
                break;
            }
        }
        if (cameraId < 0 && n > 0) cameraId = 0;
        if (cameraId < 0) return false;
        try {
            camera = Camera.open(cameraId);
        } catch (RuntimeException e) {
            camera = null;
            return false;
        }
        Camera.getCameraInfo(cameraId, info);
        front = info.facing == Camera.CameraInfo.CAMERA_FACING_FRONT;
        int degrees = displayRotation();
        int display = front ? (360 - (info.orientation + degrees) % 360) % 360 : (info.orientation - degrees + 360) % 360;
        rotation = front ? (info.orientation + degrees) % 360 : (info.orientation - degrees + 360) % 360;
        camera.setDisplayOrientation(display);
        Camera.Parameters p = camera.getParameters();
        Camera.Size best = choose(p.getSupportedPreviewSizes());
        if (best != null) p.setPreviewSize(best.width, best.height);
        List<String> focus = p.getSupportedFocusModes();
        if (focus != null && focus.contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)) p.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
        else if (focus != null && focus.contains(Camera.Parameters.FOCUS_MODE_AUTO)) p.setFocusMode(Camera.Parameters.FOCUS_MODE_AUTO);
        p.setPreviewFormat(ImageFormat.NV21);
        try {
            camera.setParameters(p);
        } catch (RuntimeException ignored) {
            // keep the defaults
        }
        Camera.Size s = camera.getParameters().getPreviewSize();
        previewW = s.width;
        previewH = s.height;
        if (surfaceReady) startPreview();
        return true;
    }

    private int displayRotation() {
        if (!(getContext() instanceof Activity)) return 0;
        switch (((Activity) getContext()).getWindowManager().getDefaultDisplay().getRotation()) {
            case Surface.ROTATION_90: return 90;
            case Surface.ROTATION_180: return 180;
            case Surface.ROTATION_270: return 270;
            default: return 0;
        }
    }

    /** A preview size near 1280x720 (enough detail for faces and QR codes, still fast). */
    private static Camera.Size choose(List<Camera.Size> sizes) {
        Camera.Size best = null;
        long bestScore = Long.MAX_VALUE;
        for (Camera.Size s : sizes) {
            long score = Math.abs((long) s.width * s.height - 1280L * 720);
            if (score < bestScore) {
                best = s;
                bestScore = score;
            }
        }
        return best;
    }

    private void startPreview() {
        if (camera == null) return;
        try {
            camera.setPreviewDisplay(surface.getHolder());
            camera.startPreview();
            autoFocus();
        } catch (Exception e) {
            stop();
        }
    }

    private void autoFocus() {
        try {
            String mode = camera.getParameters().getFocusMode();
            if (Camera.Parameters.FOCUS_MODE_AUTO.equals(mode)) camera.autoFocus((ok, cam) -> postDelayed(this::autoFocus, 2000));
        } catch (RuntimeException ignored) {
            // focus is optional
        }
    }

    public void stop() {
        wantOpen = false;
        if (camera != null) {
            try {
                camera.setPreviewCallback(null);
                camera.stopPreview();
            } catch (RuntimeException ignored) {
                // already stopped
            }
            camera.release();
            camera = null;
        }
    }

    public boolean isFront() {
        return front;
    }

    /** Requests the next preview frame. */
    public void grab(final FrameCallback cb) {
        if (camera == null) return;
        try {
            camera.setOneShotPreviewCallback((data, cam) -> cb.onFrame(data, previewW, previewH, rotation));
        } catch (RuntimeException ignored) {
            // camera closed meanwhile
        }
    }

    /** Converts a frame into an upright JPEG (mirrored like a selfie for the front camera). */
    public static byte[] toJpeg(byte[] nv21, int w, int h, int rotation, boolean mirror, int maxSide) {
        YuvImage img = new YuvImage(nv21, ImageFormat.NV21, w, h, null);
        ByteArrayOutputStream raw = new ByteArrayOutputStream();
        img.compressToJpeg(new Rect(0, 0, w, h), 90, raw);
        Bitmap b = BitmapFactory.decodeByteArray(raw.toByteArray(), 0, raw.size());
        Matrix m = new Matrix();
        float scale = Math.min(1f, maxSide / (float) Math.max(w, h));
        m.postScale(scale, scale);
        m.postRotate(rotation);
        if (mirror) m.postScale(-1, 1);
        Bitmap r = Bitmap.createBitmap(b, 0, 0, b.getWidth(), b.getHeight(), m, true);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        r.compress(Bitmap.CompressFormat.JPEG, 90, out);
        if (r != b) r.recycle();
        b.recycle();
        return out.toByteArray();
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        surfaceReady = true;
        if (wantOpen && camera != null) startPreview();
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        if (camera != null) {
            try {
                camera.stopPreview();
            } catch (RuntimeException ignored) {
                // restart below
            }
            startPreview();
        }
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        surfaceReady = false;
    }
}
