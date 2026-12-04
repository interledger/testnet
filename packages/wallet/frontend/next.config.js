const withBundleAnalyzer = require('@next/bundle-analyzer')({
  enabled: process.env.ANALYZE === 'true'
})

// No `env` and no `publicRuntimeConfig` on purpose: both resolve at build time,
// which is what tied a deployment URL to an image tag. The frontend reads
// `process.env` per request instead — see src/lib/runtimeConfig.ts, and
// scripts/start.js for the start-up check.

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  poweredByHeader: false,

  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'X-Frame-Options',
            value: 'DENY'
          },
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'none';"
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains'
          }
        ]
      }
    ]
  },
  // ESLint 9.x removed options (useEslintrc, extensions) that Next.js 14
  // passes internally. Linting is handled separately via `pnpm lint:check`.
  eslint: { ignoreDuringBuilds: true },
  // Loads src/instrumentation.ts, which starts OpenTelemetry on the server.
  experimental: { instrumentationHook: true }
}

module.exports = withBundleAnalyzer(nextConfig)
