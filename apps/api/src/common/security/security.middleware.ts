import { isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';

type Bucket = { count: number; resetAt: number };
const windowMs = 60_000;
const maxTrackedClients = 20_000;

function requestLimit(path: string, method: string): { group: string; max: number } {
  if (method === 'POST' && path === '/api/admin/sales/training') return { group: 'sales-training-upload', max: 6 };
  if (path === '/api/pos/assist/draft' || path === '/api/owner/assist/insights') return { group: 'assist', max: 12 };
  if (path === '/api/payments/cashfree/webhook') return { group: 'cashfree-webhook', max: 240 };
  if (path === '/api/owner/subscription/checkout' || path === '/api/auth/installation/checkout') return { group: 'checkout', max: 24 };
  if (path.startsWith('/api/auth/')) return { group: 'auth', max: 60 };
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && /^\/api\/(?:admin|owner)(?:\/|$)/.test(path)) {
    return { group: 'workspace-write', max: 90 };
  }
  if (path.startsWith('/api/health')) return { group: 'health', max: 120 };
  return { group: 'general', max: 300 };
}

export function createSecurityMiddleware(appEnv: string, behindRender = process.env.RENDER === 'true') {
  const productionLike = appEnv === 'production' || appEnv === 'staging';
  const buckets = new Map<string, Bucket>();
  const overflow = new Map<string, Bucket>();
  let lastSweep = 0;

  return (req: Request, res: Response, next: NextFunction) => {
    const path = req.path.toLowerCase().replace(/\/+$/, '');
    const method = req.method.toUpperCase();

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    if (productionLike) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (method === 'OPTIONS') return next();

    const now = Date.now();
    if (now - lastSweep >= windowMs) {
      lastSweep = now;
      for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
    }

    // Render's public ingress overwrites CF-Connecting-IP. Other hosts use the
    // transport address unless their Express app explicitly configures a trusted proxy.
    // Rate limiting runs before authentication, so bearer text is never an identity here.
    const edgeAddress = behindRender ? req.get('cf-connecting-ip') : undefined;
    const address = edgeAddress && isIP(edgeAddress) ? edgeAddress : req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const limit = requestLimit(path, method);
    const key = `${limit.group}:${address}`;
    const tracked = buckets.has(key) || buckets.size < maxTrackedClients;
    const storage = tracked ? buckets : overflow;
    const bucketKey = tracked ? key : limit.group;
    const current = storage.get(bucketKey);
    const bucket = !current || current.resetAt <= now
      ? { count: 1, resetAt: now + windowMs }
      : { count: current.count + 1, resetAt: current.resetAt };
    storage.set(bucketKey, bucket);

    res.setHeader('X-RateLimit-Limit', limit.max);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, limit.max - bucket.count));
    res.setHeader('X-RateLimit-Reset', Math.ceil(bucket.resetAt / 1000));
    if (bucket.count <= limit.max) return next();

    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    res.setHeader('Retry-After', retryAfter);
    return res.status(429).json({
      success: false,
      statusCode: 429,
      message: 'Too many requests. Please wait a moment and try again.',
      requestId: res.getHeader('x-request-id') ?? 'unknown',
      retryAfterSeconds: retryAfter
    });
  };
}
