/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  experimental: {
    // ffmpeg-static and ffprobe-static both ship a native binary path
    // lookup that must not be bundled by webpack for server components /
    // route handlers — bundling rewrites the resolved path into
    // `.next/server/vendor-chunks/...`, where the actual binary was never
    // copied, causing a `spawn ... ENOENT` at runtime. Keeping both as real
    // Node requires preserves the correct on-disk binary path.
    serverComponentsExternalPackages: ['ffmpeg-static', 'ffprobe-static'],
  },
};

module.exports = nextConfig;
