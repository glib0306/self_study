/**
 * Next.js renders the Teacher UI only. The app is statically exported to ./out and
 * served to Electron through the app:// protocol (see electron/main.ts), so no
 * server-side Next.js features may be used.
 * @type {import('next').NextConfig}
 */
module.exports = {
  reactStrictMode: true,
  swcMinify: true,
  trailingSlash: false,
  images: { unoptimized: true },
  eslint: { ignoreDuringBuilds: true },
  webpack: (config, { isServer }) => {
    if (!isServer) {
      // The renderer never touches Node built-ins; Electron's preload bridge does that.
      config.resolve.fallback = Object.assign({}, config.resolve.fallback, { fs: false, path: false, crypto: false });
    }
    return config;
  }
};
