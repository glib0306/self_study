import { Head, Html, Main, NextScript } from 'next/document';

/**
 * Content-Security-Policy for the packaged app: scripts and models only from
 * the app itself, the camera stream as media, no network access. Face
 * recognition (TensorFlow.js) needs WebAssembly/blob workers. Development
 * (next dev) needs eval for hot reload, so the policy applies to builds only.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob: mediastream:",
  "font-src 'self' data:",
  "worker-src blob:",
  "connect-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ');

export default function Document() {
  return (
    <Html lang="en">
      <Head>{process.env.NODE_ENV === 'production' && <meta httpEquiv="Content-Security-Policy" content={CSP} />}</Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
