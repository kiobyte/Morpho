import { Router, type Response } from 'express';

function isAllowedLocalHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(hostHeader.trim());
}

function isAllowedLocalOrigin(origin: string, boundPort: number): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:') return false;
    if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) return false;
    const p = Number(parsed.port || '80');
    return p === boundPort || p === 5173;
  } catch {
    return false;
  }
}

/** A browser cache would keep pictures of the user's files after the app has ended. */
const PRIVATE_CONTENT = 'private, no-store';

export function applyPreviewSecurityHeaders(res: Response, mimeType: string): void {
  const lower = mimeType.toLowerCase();
  if (lower.includes('html') || lower.includes('svg') || lower.includes('xml')) {
    res.setHeader(
      'Content-Security-Policy',
      "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;"
    );
  }
}

/** The app loads everything from its own server, so nothing a document brings along can run or call out. */
export const APP_CONTENT_POLICY = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Only the app itself, on this computer, gets an answer:
 * 1) Block DNS Rebinding via strict Host check
 * 2) Block cross-site browser requests & reject untrusted Origins (no wildcard CORS!)
 * 3) Enforce per-session X-Mutabo-Token when configured (Electron desktop mode)
 */
export function localOnly(port: () => number, authToken?: string): Router {
  const router = Router();
  router.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    if (!isAllowedLocalHost(req.headers.host)) {
      res.status(403).json({ error: 'Forbidden host' });
      return;
    }

    const origin = req.headers.origin;
    if (origin) {
      if (!isAllowedLocalOrigin(origin, port())) {
        res.status(403).json({ error: 'Cross-origin access denied' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Mutabo-Token');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    }

    next();
  });
  // Hung on the path as the routes below are, so that whatever reaches one of them, "/API/…" included, has been checked
  router.use('/api', (req, res, next) => {
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      res.status(403).json({ error: 'Cross-site API request denied' });
      return;
    }
    if (authToken && req.method !== 'OPTIONS' && req.headers['x-mutabo-token'] !== authToken) {
      res.status(401).json({ error: 'Unauthorized local engine request' });
      return;
    }
    res.setHeader('Cache-Control', PRIVATE_CONTENT);
    next();
  });
  router.use((req, res, next) => {
    if (req.method === 'OPTIONS') res.status(204).end();
    else next();
  });
  return router;
}
