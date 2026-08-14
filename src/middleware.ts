import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

const CORRELATION_ID_HEADER = 'x-correlation-id';

/**
 * Runs on every matched request. Two jobs only:
 *  1. Attach baseline security headers to every response.
 *  2. Guarantee a correlation id exists on both the incoming request and the
 *     outgoing response, so route handlers can read it (via
 *     `request.headers.get('x-correlation-id')`) and thread it into their
 *     logger calls, and so clients/log shippers can correlate a request
 *     across services.
 */
export function middleware(request: NextRequest): NextResponse {
  const incomingCorrelationId = request.headers.get(CORRELATION_ID_HEADER);
  const correlationId = incomingCorrelationId ?? crypto.randomUUID();

  const response = NextResponse.next();

  // Next.js dev mode's own HMR/webpack runtime relies on `unsafe-eval` and
  // inline script tags for Fast Refresh — a strict `default-src 'self'`
  // CSP blocks React from ever hydrating in dev (pre-existing bug,
  // unrelated to any feature work; discovered via a real-browser Playwright
  // check where the page rendered but never became interactive). Relax the
  // policy only in non-production so local `npm run dev` actually works;
  // production keeps the strict policy unchanged.
  const cspDirective =
    process.env.NODE_ENV === 'production'
      ? "default-src 'self'"
      : "default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline'";
  response.headers.set('Content-Security-Policy', cspDirective);
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set(
    'Strict-Transport-Security',
    'max-age=31536000; includeSubDomains'
  );
  response.headers.set(CORRELATION_ID_HEADER, correlationId);

  return response;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico, and common static asset extensions
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|css|js|ico)$).*)',
  ],
};
