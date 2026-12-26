import { Request } from 'express';

export function isSameOriginStrict(
  req: Request,
  allowedOrigins: string[],
  options: { allowCustomHeader?: boolean; requireAdminHeader?: boolean } = {}
): boolean {
  const secFetchSite = req.headers['sec-fetch-site'];
  if (secFetchSite === 'cross-site') return false;

  const hasAdminHeader = req.headers['x-mwl-admin'] === '1';
  if (options.requireAdminHeader && !hasAdminHeader) {
    return false;
  }

  const reqHost = req.get('host');
  const expectedProto = `${req.protocol}:`;

  const matchUrlOrigin = (raw: string): boolean => {
    if (allowedOrigins.includes(raw)) return true;
    if (!reqHost) return false;
    try {
      const parsed = new URL(raw);
      if (allowedOrigins.includes(parsed.origin)) return true;
      return parsed.protocol === expectedProto && parsed.host === reqHost;
    } catch {
      return false;
    }
  };

  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length > 0) {
    return matchUrlOrigin(origin);
  }

  const referer = req.headers.referer;
  if (typeof referer === 'string' && referer.length > 0) {
    return matchUrlOrigin(referer);
  }

  if (options.allowCustomHeader && hasAdminHeader) {
    return true;
  }

  if (secFetchSite === 'same-origin') {
    return true;
  }

  return false;
}

export function parseIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (!trimmed) return false;
  if (trimmed === '*') return true;

  const normalize = (tag: string) => tag.trim().replace(/^W\//i, '');
  const target = normalize(etag);
  return trimmed.split(',').some((part) => normalize(part) === target);
}

export function matchesIfRange(
  header: string | undefined,
  etag: string,
  lastModifiedMs: number
): boolean {
  if (!header) return true;
  const trimmed = header.trim();
  if (!trimmed) return true;
  // RFC 9110: strong comparison for ETags (weak ETags MUST NOT match If-Range).
  if (trimmed.startsWith('W/') || trimmed.startsWith('w/')) return false;
  if (trimmed.startsWith('"')) {
    return trimmed === etag;
  }
  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) return false;
  return Math.floor(lastModifiedMs / 1000) <= Math.floor(parsedMs / 1000);
}

export class SingleFlight<T> {
  private readonly inFlight = new Map<string, Promise<T>>();

  async run(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const promise = fn().finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }
}
