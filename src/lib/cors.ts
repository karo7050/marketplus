// ====== CORS helper for API routes ======
// Same-origin is the default (the dashboard calls its own API routes).
// Cross-origin browser access is allowed only from an explicit allow-list
// (local dev + preview deployments); everything else gets no ACAO header,
// which makes the browser block the response. Server-to-server callers are
// unaffected by CORS. `Authorization` is listed so authenticated calls can
// actually pass preflight instead of failing inconsistently.

import { NextRequest, NextResponse } from "next/server";

const ALLOWED_ORIGINS = new Set<string>([
  "https://app.marketplus.workers.dev",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
]);

function resolveOrigin(request?: NextRequest): string | null {
  const origin = request?.headers.get("origin");
  if (!origin) return null; // same-origin / server call: no CORS headers needed
  if (ALLOWED_ORIGINS.has(origin)) return origin;
  // Allow Vercel/Cloudflare preview hosts of this project, if ever used.
  if (/^https:\/\/[a-z0-9-]+\.marketplus\.pages\.dev$/.test(origin)) return origin;
  return null;
}

/** JSON response with CORS headers attached (origin-reflecting allow-list). */
export function jsonCors<T>(data: T, init?: ResponseInit, request?: NextRequest): NextResponse {
  const res = NextResponse.json(data, init);
  const origin = resolveOrigin(request);
  res.headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.headers.set("Access-Control-Allow-Headers", "Content-Type, Accept, Authorization");
  res.headers.set("Access-Control-Max-Age", "86400");
  if (origin) {
    res.headers.set("Access-Control-Allow-Origin", origin);
    res.headers.set("Vary", "Origin");
  }
  return res;
}

/** Preflight handler for OPTIONS requests. */
export function optionsCors(request?: NextRequest): NextResponse {
  const origin = resolveOrigin(request);
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization",
    "Access-Control-Max-Age": "86400",
  };
  if (origin) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
  }
  return new NextResponse(null, { status: 204, headers }) as NextResponse;
}
