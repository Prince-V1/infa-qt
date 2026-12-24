import type { NextConfig } from 'next';

const backendApiUrl = process.env.BACKEND_API_URL?.replace(/\/$/, '');

const nextConfig: NextConfig = {
  transpilePackages: ['@infa-qt/shared', '@infa-qt/db'],
  images: {
    unoptimized: true,
  },
  async rewrites() {
    // When deployed on Vercel pointing to the Render Express API,
    // proxy /api/* same-origin so HTTP-only Discord OAuth2 cookies work reliably.
    if (!backendApiUrl) return [];
    const base = backendApiUrl.endsWith('/api')
      ? backendApiUrl
      : `${backendApiUrl}/api`;
    return [
      {
        source: '/api/:path*',
        destination: `${base}/:path*`,
      },
    ];
  },
};

export default nextConfig;
