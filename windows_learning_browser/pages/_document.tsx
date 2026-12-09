import { Head, Html, Main, NextScript } from 'next/document';

/**
 * Content-Security-Policy for the packaged app: scripts only from the app
 * itself, media from the app and the asset protocol, no network access.
 * Development (next dev) needs eval for hot reload, so the policy is applied
 * to production builds only.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' pe-asset: data: blob:",
  "media-src 'self' pe-asset: blob: mediastream:",
  "font-src 'self' data:",
  "worker-src blob:",
  "connect-src 'self' pe-asset: data: blob:",
  "frame-src 'self' blob: data: about:",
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
