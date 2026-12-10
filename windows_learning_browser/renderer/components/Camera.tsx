/**
 * Camera preview used for face sign-in/enrollment and QR license scanning.
 * The stream is stopped as soon as the component unmounts.
 */
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { CameraOff } from 'lucide-react';
import jsQR from 'jsqr';

export interface CameraHandle {
  video(): HTMLVideoElement | null;
  /** Reads a QR code from the current frame, or null. */
  scanQr(): string | null;
}

export const Camera = forwardRef<CameraHandle, { onReady?: () => void; onError?: (message: string) => void; mirrored?: boolean; overlay?: React.ReactNode; height?: number; /** Ask for a 1080p stream (QR scanning). */ hd?: boolean }>(function Camera(props, ref) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scanTurn = useRef(0);
  const [error, setError] = useState<string | null>(null);

  useImperativeHandle(ref, () => ({
    video: () => videoRef.current,
    scanQr: () => {
      const v = videoRef.current;
      if (!v || !v.videoWidth) return null;
      if (!canvasRef.current) canvasRef.current = document.createElement('canvas');
      const c = canvasRef.current;
      // Each call reads the frame another way: jsQR finds dense codes (score codes) at different
      // scales depending on the distance, blur and noise, and a live video offers many frames.
      const turn = scanTurn.current++ % 3;
      const vw = v.videoWidth;
      const vh = v.videoHeight;
      // Source rectangle: the whole frame, or its centre (where the guide frame is) on turn 2.
      const sw = turn === 2 ? Math.round(vw * 0.6) : vw;
      const sh = turn === 2 ? Math.round(vh * 0.9) : vh;
      const sx = Math.round((vw - sw) / 2);
      const sy = Math.round((vh - sh) / 2);
      const scale = Math.min(1, (turn === 1 ? 1280 : 800) / sw);
      c.width = Math.round(sw * scale);
      c.height = Math.round(sh * scale);
      const g = c.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings);
      if (!g) return null;
      g.imageSmoothingQuality = 'high';
      g.drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
      const img = g.getImageData(0, 0, c.width, c.height);
      const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      return code ? code.data : null;
    }
  }));

  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError('No camera is available.');
      if (props.onError) props.onError('No camera is available.');
      return;
    }
    navigator.mediaDevices
      .getUserMedia({ video: props.hd ? { width: { ideal: 1920 }, height: { ideal: 1080 }, facingMode: 'user' } : { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }, audio: false })
      .then((s) => {
        if (cancelled) {
          s.getTracks().forEach((x) => x.stop());
          return;
        }
        stream = s;
        const v = videoRef.current;
        if (v) {
          v.srcObject = s;
          v.onloadedmetadata = () => {
            v.play().catch(() => undefined);
            if (props.onReady) props.onReady();
          };
        }
      })
      .catch((e: Error) => {
        const msg = e && e.name === 'NotAllowedError' ? 'Camera access was denied.' : e && e.name === 'NotFoundError' ? 'No camera was found on this computer.' : 'The camera could not be started.';
        setError(msg);
        if (props.onError) props.onError(msg);
      });
    return () => {
      cancelled = true;
      if (stream) stream.getTracks().forEach((x) => x.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="camera" style={{ height: props.height || 300 }}>
      {error ? (
        <div className="camera-error">
          <CameraOff size={36} />
          <div>{error}</div>
        </div>
      ) : (
        <video ref={videoRef} muted playsInline style={props.mirrored !== false ? { transform: 'scaleX(-1)' } : undefined} />
      )}
      {!error && props.overlay}
    </div>
  );
});
