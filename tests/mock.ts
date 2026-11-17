import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Recorded {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export interface Mock {
  url: string;
  port: number;
  requests: Recorded[];
  close: () => Promise<void>;
}

const ALLOWED = 'http://app.test';

/**
 * Local mock API used by tests. Routes:
 *  /echo            records + echoes request as JSON
 *  /slow            responds after 1500ms
 *  /big?n=BYTES     responds with n bytes
 *  /cors/<mode>     CORS behaviours: none | wildcard | specific | creds-wildcard | preflight-rejected | preflight-rejected-acao
 */
export function startMock(port = 0): Promise<Mock> {
  const requests: Recorded[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const rec: Recorded = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body };
      requests.push(rec);
      const u = new URL(req.url ?? '/', 'http://x');

      if (u.pathname === '/slow') {
        setTimeout(() => {
          res.writeHead(200).end('late');
        }, 1500);
        return;
      }
      if (u.pathname === '/big') {
        const n = Number(u.searchParams.get('n') ?? 0);
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(Buffer.alloc(n, 97));
        return;
      }
      if (u.pathname === '/status') {
        res.writeHead(418, 'I am a teapot', { 'Content-Type': 'application/json', 'X-Multi': 'a' });
        res.end(JSON.stringify({ tea: true }));
        return;
      }
      if (u.pathname.startsWith('/cors/')) return cors(u.pathname.slice(6), req, res);

      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Mock': 'yes' });
      res.end(JSON.stringify({ method: rec.method, url: rec.url, headers: rec.headers, body }));
    });
  });

  function cors(mode: string, req: http.IncomingMessage, res: http.ServerResponse) {
    const isPre = req.method === 'OPTIONS' && !!req.headers['access-control-request-method'];
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    const full = { 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Custom' };
    switch (mode) {
      case 'none':
        break;
      case 'wildcard':
        h['Access-Control-Allow-Origin'] = '*';
        if (isPre) Object.assign(h, full, { 'Access-Control-Max-Age': '600' });
        break;
      case 'specific':
        if (req.headers.origin === ALLOWED) {
          h['Access-Control-Allow-Origin'] = ALLOWED;
          h['Vary'] = 'Origin';
          h['Access-Control-Allow-Credentials'] = 'true';
          if (isPre) Object.assign(h, full, { 'Access-Control-Max-Age': '600' });
        }
        break;
      case 'creds-wildcard':
        h['Access-Control-Allow-Origin'] = '*';
        h['Access-Control-Allow-Credentials'] = 'true';
        if (isPre) Object.assign(h, full, { 'Access-Control-Max-Age': '600' });
        break;
      case 'preflight-rejected':
        if (isPre) {
          res.writeHead(403, h).end('{"error":"no preflight"}');
          return;
        }
        break;
      case 'preflight-rejected-acao':
        h['Access-Control-Allow-Origin'] = '*';
        if (isPre) {
          res.writeHead(405, h).end('{}');
          return;
        }
        break;
      case 'limited':
        // allows origin but only GET and no custom headers
        h['Access-Control-Allow-Origin'] = '*';
        if (isPre) Object.assign(h, { 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '60' });
        break;
    }
    res.writeHead(isPre ? 204 : 200, h);
    res.end(isPre ? undefined : JSON.stringify({ ok: true }));
  }

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const p = (server.address() as AddressInfo).port;
      resolve({
        url: `http://127.0.0.1:${p}`,
        port: p,
        requests,
        close: () =>
          new Promise<void>((r) => {
            server.closeAllConnections();
            server.close(() => r());
          }),
      });
    });
  });
}

export const MOCK_ALLOWED_ORIGIN = ALLOWED;
