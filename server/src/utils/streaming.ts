import fs from 'fs';
import { pipeline } from 'stream';
import { Request, Response } from 'express';
import { matchesIfRange, parseIfNoneMatch } from './http';

export interface SendAudioFileOptions {
  filePath: string;
  contentType: string;
  etag: string;
  cacheControl?: string;
  extraHeaders?: Record<string, string>;
  logLabel?: string;
}

function logPipelineError(label: string, err: NodeJS.ErrnoException | null) {
  if (!err || err.code === 'ERR_STREAM_PREMATURE_CLOSE' || err.code === 'ECONNRESET') return;
  console.error(`${label} stream error:`, err.message);
}

/**
 * Streams a local audio file with RFC 9110 Range, If-Range, weak ETag (If-None-Match),
 * HEAD support, and multi-range 200 fallback.
 */
export async function sendAudioFileStream(
  req: Request,
  res: Response,
  opts: SendAudioFileOptions
): Promise<boolean> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(opts.filePath);
    if (!stat.isFile()) return false;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false;
    }
    throw err;
  }

  const fileSize = stat.size;
  const label = opts.logLabel ?? 'stream';

  res.setHeader('ETag', opts.etag);
  res.setHeader('Last-Modified', stat.mtime.toUTCString());
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (opts.cacheControl) {
    res.setHeader('Cache-Control', opts.cacheControl);
  }
  if (opts.extraHeaders) {
    for (const [k, v] of Object.entries(opts.extraHeaders)) {
      res.setHeader(k, v);
    }
  }

  if (!req.headers.range && parseIfNoneMatch(req.headers['if-none-match'], opts.etag)) {
    res.status(304).end();
    return true;
  }

  const rawRange = req.headers.range;
  const ifRange = typeof req.headers['if-range'] === 'string' ? req.headers['if-range'] : undefined;
  const rangeAllowed = rawRange && matchesIfRange(ifRange, opts.etag, stat.mtimeMs);

  if (rangeAllowed && rawRange) {
    // RFC 9110: multi-range requests fall back cleanly to 200 full representation.
    if (rawRange.includes(',')) {
      res.writeHead(200, {
        'Content-Length': fileSize,
        'Content-Type': opts.contentType,
      });
      if (req.method === 'HEAD') {
        res.end();
        return true;
      }
      pipeline(fs.createReadStream(opts.filePath), res, (err) => logPipelineError(label, err));
      return true;
    }

    const match = /^bytes=(\d*)-(\d*)$/.exec(rawRange.trim());
    if (!match || (match[1] === '' && match[2] === '')) {
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      res.status(416).json({ error: { code: 'RANGE_NOT_SATISFIABLE', message: 'Invalid Range header' } });
      return true;
    }

    let start: number;
    let end: number;
    if (match[1] === '') {
      const suffix = Number.parseInt(match[2] ?? '', 10);
      if (!Number.isFinite(suffix) || suffix <= 0 || fileSize === 0) {
        res.setHeader('Content-Range', `bytes */${fileSize}`);
        res.status(416).json({ error: { code: 'RANGE_NOT_SATISFIABLE', message: 'Invalid suffix range' } });
        return true;
      }
      start = Math.max(0, fileSize - suffix);
      end = fileSize - 1;
    } else {
      start = Number.parseInt(match[1] ?? '', 10);
      end = match[2] ? Math.min(Number.parseInt(match[2], 10), fileSize - 1) : fileSize - 1;
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || end < start) {
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      res.status(416).json({ error: { code: 'RANGE_NOT_SATISFIABLE', message: 'Range out of bounds' } });
      return true;
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Content-Length': chunkSize,
      'Content-Type': opts.contentType,
    });
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    pipeline(fs.createReadStream(opts.filePath, { start, end }), res, (err) =>
      logPipelineError(`${label}-range`, err)
    );
    return true;
  }

  res.writeHead(200, {
    'Content-Length': fileSize,
    'Content-Type': opts.contentType,
  });
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  pipeline(fs.createReadStream(opts.filePath), res, (err) => logPipelineError(label, err));
  return true;
}
