/**
 * Camera preview for face sign-in and face enrollment. The stream is stopped
 * as soon as the component unmounts; frames are never stored.
 */
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { CameraOff } from 'lucide-react';

export interface CameraHandle {
  video(): HTMLVideoElement | null;
}

export const Camera = forwardRef<CameraHandle, { onReady?: () => void; onError?: (message: string) => void; overlay?: React.ReactNode; height?: number }>(function Camera(props, ref) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);

  useImperativeHandle(ref, () => ({ video: () => videoRef.current }));

  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    const fail = (msg: string) => {
      setError(msg);
      if (props.onError) props.onError(msg);
    };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      fail('No camera is available.');
      return;
    }
    navigator.mediaDevices
      .getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }, audio: false })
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
      .catch((e: Error) => fail(e && e.name === 'NotAllowedError' ? 'Camera access was denied.' : e && e.name === 'NotFoundError' ? 'No camera was found on this computer.' : 'The camera could not be started.'));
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
        <video ref={videoRef} muted playsInline style={{ transform: 'scaleX(-1)' }} />
      )}
      {!error && props.overlay}
    </div>
  );
});
