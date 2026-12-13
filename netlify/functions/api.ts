import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type express from 'express';
import { createInfraApp } from '../../server/createApp';
import { buildCorsHeaders } from '../../server/httpSecurity';
import { redactSecrets } from '../../server/safetyEngine';

let cachedAppPromise: Promise<express.Express> | null = null;

function getApp(): Promise<express.Express> {
  if (!cachedAppPromise) {
    cachedAppPromise = createInfraApp().catch((err) => {
      cachedAppPromise = null;
      throw err;
    });
  }
  return cachedAppPromise;
}

export async function dispatchExpressRequest(app: express.Express, req: Request): Promise<Response> {
  const parsedUrl = new URL(req.url);
  let pathname = parsedUrl.pathname || '/';
  if (pathname.startsWith('/.netlify/functions/api')) {
    pathname = pathname.slice('/.netlify/functions/api'.length) || '/';
  }
  const targetUrl = `${pathname}${parsedUrl.search}`;

  const bodyArrayBuffer =
    req.method === 'GET' || req.method === 'HEAD' ? new ArrayBuffer(0) : await req.arrayBuffer();
  const bodyBuffer = Buffer.from(bodyArrayBuffer);

  const reqStream = new Readable({
    read() {
      if (bodyBuffer.byteLength > 0) {
        this.push(bodyBuffer);
      }
      this.push(null);
    },
  }) as any;

  const headersObj: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    headersObj[key.toLowerCase()] = value;
  });
  if (bodyBuffer.byteLength > 0 && !headersObj['content-length']) {
    headersObj['content-length'] = String(bodyBuffer.byteLength);
  }

  reqStream.url = targetUrl;
  reqStream.originalUrl = targetUrl;
  reqStream.method = req.method;
  reqStream.headers = headersObj;
  reqStream.httpVersion = '1.1';
  reqStream.httpVersionMajor = 1;
  reqStream.httpVersionMinor = 1;
  reqStream.ip =
    headersObj['x-nf-client-connection-ip'] ||
    (headersObj['x-forwarded-for'] || '').split(',')[0].trim() ||
    '127.0.0.1';
  reqStream.connection = { remoteAddress: reqStream.ip };
  reqStream.socket = {
    remoteAddress: reqStream.ip,
    encrypted: parsedUrl.protocol === 'https:',
    destroyed: false,
    destroy: () => {},
  };

  return new Promise<Response>((resolve) => {
    const resEmitter = new EventEmitter() as any;
    const rawHeaders = new Map<string, { name: string; value: string | string[] }>();
    const chunks: Buffer[] = [];
    let resolved = false;
    let statusCode = 200;
    let statusMessage = '';

    resEmitter.statusCode = 200;
    resEmitter.headersSent = false;
    resEmitter.writableEnded = false;
    resEmitter.finished = false;
    resEmitter.locals = Object.create(null);

    resEmitter.setHeader = (name: string, value: number | string | readonly string[]) => {
      const key = String(name).toLowerCase();
      const val = Array.isArray(value) ? value.map(String) : String(value);
      rawHeaders.set(key, { name: String(name), value: val });
      return resEmitter;
    };

    resEmitter.getHeader = (name: string) => {
      return rawHeaders.get(String(name).toLowerCase())?.value;
    };

    resEmitter.getHeaders = () => {
      const out: Record<string, string | string[]> = {};
      for (const [k, v] of rawHeaders.entries()) {
        out[k] = v.value;
      }
      return out;
    };

    resEmitter.getHeaderNames = () => Array.from(rawHeaders.keys());

    resEmitter.hasHeader = (name: string) => rawHeaders.has(String(name).toLowerCase());

    resEmitter.removeHeader = (name: string) => {
      rawHeaders.delete(String(name).toLowerCase());
    };

    resEmitter.appendHeader = (name: string, value: string | string[]) => {
      const key = String(name).toLowerCase();
      const prev = rawHeaders.get(key)?.value;
      const incoming = Array.isArray(value) ? value : [String(value)];
      if (!prev) {
        rawHeaders.set(key, { name: String(name), value: incoming.length === 1 ? incoming[0] : incoming });
      } else {
        const merged = [...(Array.isArray(prev) ? prev : [prev]), ...incoming];
        rawHeaders.set(key, { name: String(name), value: merged });
      }
      return resEmitter;
    };

    resEmitter.writeHead = (code: number, msgOrHeaders?: any, maybeHeaders?: any) => {
      statusCode = code;
      resEmitter.statusCode = code;
      let hdrs: Record<string, any> | undefined;
      if (typeof msgOrHeaders === 'string') {
        statusMessage = msgOrHeaders;
        hdrs = maybeHeaders;
      } else {
        hdrs = msgOrHeaders;
      }
      if (hdrs && typeof hdrs === 'object') {
        for (const [k, v] of Object.entries(hdrs)) {
          if (v !== undefined) resEmitter.setHeader(k, v as any);
        }
      }
      resEmitter.headersSent = true;
      return resEmitter;
    };

    resEmitter.flushHeaders = () => {
      resEmitter.headersSent = true;
    };

    resEmitter.write = (chunk: any, encoding?: any, cb?: any) => {
      resEmitter.headersSent = true;
      if (chunk !== undefined && chunk !== null) {
        if (Buffer.isBuffer(chunk)) {
          chunks.push(chunk);
        } else if (chunk instanceof Uint8Array) {
          chunks.push(Buffer.from(chunk));
        } else {
          chunks.push(Buffer.from(String(chunk), typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8'));
        }
      }
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      return true;
    };

    resEmitter.end = (chunk?: any, encoding?: any, cb?: any) => {
      if (typeof chunk === 'function') {
        cb = chunk;
        chunk = undefined;
      } else if (typeof encoding === 'function') {
        cb = encoding;
        encoding = undefined;
      }
      if (chunk !== undefined && chunk !== null) {
        resEmitter.write(chunk, encoding);
      }
      if (!resEmitter.writableEnded) {
        resEmitter.headersSent = true;
        resEmitter.writableEnded = true;
        resEmitter.finished = true;
        statusCode = resEmitter.statusCode || statusCode || 200;
        if (!resolved) {
          resolved = true;
          const responseHeaders = new Headers();
          for (const [, entry] of rawHeaders.entries()) {
            if (Array.isArray(entry.value)) {
              for (const v of entry.value) {
                responseHeaders.append(entry.name, v);
              }
            } else {
              responseHeaders.set(entry.name, entry.value);
            }
          }
          const finalBody =
            statusCode === 204 || statusCode === 304 || req.method === 'HEAD'
              ? null
              : Buffer.concat(chunks);
          resolve(
            new Response(finalBody, {
              status: statusCode,
              statusText: statusMessage || undefined,
              headers: responseHeaders,
            })
          );
        }
        resEmitter.emit('finish');
        resEmitter.emit('close');
      }
      if (typeof cb === 'function') cb();
      return resEmitter;
    };

    try {
      (app as any)(reqStream, resEmitter, (err: any) => {
        if (resolved) return;
        if (err) {
          console.error('[Netlify API] Unhandled Express error:', redactSecrets(String(err?.stack || err)));
          resEmitter.statusCode = typeof err?.status === 'number' ? err.status : 500;
          resEmitter.setHeader('Content-Type', 'application/json');
          resEmitter.end(
            JSON.stringify({
              type: 'error',
              code: err?.code || 'INTERNAL_SERVER_ERROR',
              error: 'Internal Server Error',
            })
          );
        } else if (!resEmitter.writableEnded) {
          resEmitter.statusCode = 404;
          resEmitter.setHeader('Content-Type', 'application/json');
          resEmitter.end(
            JSON.stringify({
              error: `API route not found: ${pathname}`,
              code: 'NOT_FOUND',
            })
          );
        }
      });
    } catch (syncErr: any) {
      if (!resolved) {
        resolved = true;
        console.error('[Netlify API] Express dispatch exception:', redactSecrets(String(syncErr?.stack || syncErr)));
        resolve(
          Response.json(
            {
              type: 'error',
              code: syncErr?.code || 'API_DISPATCH_ERROR',
              error: 'Backend request failed.',
            },
            { status: 500, headers: buildCorsHeaders(req.headers.get('origin'), 'GET, POST, PUT, PATCH, DELETE, OPTIONS') }
          )
        );
      }
    }
  });
}

export default async (req: Request): Promise<Response> => {
  try {
    const app = await getApp();
    return await dispatchExpressRequest(app, req);
  } catch (err: any) {
    console.error('[Netlify API] Function boot/runtime error:', redactSecrets(String(err?.stack || err)));
    return Response.json(
      {
        type: 'error',
        code: err?.code || 'SERVER_BOOT_ERROR',
        error: redactSecrets(err?.message || 'Backend initialization failed.'),
      },
      {
        status: 500,
        headers: buildCorsHeaders(req.headers.get('origin'), 'GET, POST, PUT, PATCH, DELETE, OPTIONS'),
      }
    );
  }
};
