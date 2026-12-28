import type { NextConfig } from "next";

// Security headers applied to every route (pages + API). They harden the
// public dashboard without breaking anything: the app renders its own
// inline styles (Tailwind compiles to real stylesheets, and the chart
// canvas needs no special allowance).
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
  {
    key: "Content-Security-Policy",
    // No script-src 'unsafe-eval' needed in production; styles need
    // 'unsafe-inline' because Next injects inline styles for hydration
    // and the chart legend uses inline SVG/canvas styling.
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "font-src 'self' data:",
      // Supabase project domain is public info (it ships in the client
      // bundle as the auth/db endpoint) — needed for client-side auth
      // (https) and future realtime auth refresh (wss).
      "connect-src 'self' https://api.github.com https://awkcnbqpfgelgadevgcn.supabase.co wss://awkcnbqpfgelgadevgcn.supabase.co",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  // Use standalone for general builds; Cloudflare adapter overrides this.
  output: "standalone",
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
