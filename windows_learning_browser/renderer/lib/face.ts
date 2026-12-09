/**
 * Face recognition in the renderer (SRS 6.2) with face-api (TensorFlow.js),
 * loaded on demand from the app's own files: no network access, no cloud
 * service. Only the 128-number descriptor of the detected face is handed to
 * the main process; camera frames are never stored or sent anywhere.
 */

interface FaceApiDetection {
  detection: { score: number; box: { x: number; y: number; width: number; height: number } };
  descriptor: Float32Array;
}

interface FaceApi {
  tf: { setBackend(name: string): Promise<boolean>; ready(): Promise<void>; getBackend(): string };
  nets: {
    tinyFaceDetector: { loadFromUri(uri: string): Promise<void>; isLoaded: boolean };
    faceLandmark68Net: { loadFromUri(uri: string): Promise<void>; isLoaded: boolean };
    faceRecognitionNet: { loadFromUri(uri: string): Promise<void>; isLoaded: boolean };
  };
  TinyFaceDetectorOptions: new (o: { inputSize: number; scoreThreshold: number }) => unknown;
  detectAllFaces(input: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement, options: unknown): {
    withFaceLandmarks(): { withFaceDescriptors(): Promise<FaceApiDetection[]> };
  };
}

declare global {
  interface Window {
    faceapi?: FaceApi;
  }
}

let loading: Promise<FaceApi> | null = null;

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('The face recognition component could not be loaded.'));
    document.head.appendChild(s);
  });
}

/** Loads face-api and its three models (detector, landmarks, recognition). */
export function loadFaceApi(): Promise<FaceApi> {
  if (loading) return loading;
  loading = (async () => {
    if (!window.faceapi) await loadScript('/vendor/face-api.js');
    const f = window.faceapi;
    if (!f) throw new Error('The face recognition component could not be loaded.');
    try {
      await f.tf.setBackend('webgl');
    } catch (e) {
      await f.tf.setBackend('cpu');
    }
    await f.tf.ready();
    await Promise.all([f.nets.tinyFaceDetector.loadFromUri('/models'), f.nets.faceLandmark68Net.loadFromUri('/models'), f.nets.faceRecognitionNet.loadFromUri('/models')]);
    return f;
  })();
  loading.catch(() => {
    loading = null;
  });
  return loading;
}

export interface FaceSample {
  descriptor: number[];
  score: number;
  box: { x: number; y: number; width: number; height: number };
}

export class FaceError extends Error {}

/**
 * Computes the face descriptor of the single face in the input. Fails when no
 * face or more than one face is visible, or the face is too small.
 */
export async function faceDescriptor(input: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement): Promise<FaceSample> {
  const f = await loadFaceApi();
  const results = await f.detectAllFaces(input, new f.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 })).withFaceLandmarks().withFaceDescriptors();
  if (results.length === 0) throw new FaceError('No face detected. Look at the camera in good light.');
  if (results.length > 1) throw new FaceError('More than one face is visible. Only the student should be in front of the camera.');
  const r = results[0];
  const width = input instanceof HTMLVideoElement ? input.videoWidth : input.width;
  if (r.detection.box.width < Math.max(60, width * 0.12)) throw new FaceError('Move closer to the camera.');
  return { descriptor: Array.from(r.descriptor), score: r.detection.score, box: r.detection.box };
}

export function backendName(): string {
  return window.faceapi ? window.faceapi.tf.getBackend() : '';
}

/** Used by the automated self-test: descriptors of every face in an image (data URL), left to right. */
if (typeof window !== 'undefined')
  (window as unknown as { __leFace: (url: string) => Promise<number[][]> }).__leFace = async (url: string) => {
    const f = await loadFaceApi();
    const img = new Image();
    img.src = url;
    await img.decode();
    const all = await f.detectAllFaces(img, new f.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 })).withFaceLandmarks().withFaceDescriptors();
    return all.sort((a, b) => a.detection.box.x - b.detection.box.x).map((r) => Array.from(r.descriptor));
  };
