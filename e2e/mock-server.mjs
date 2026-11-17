// Local mock API for E2E (127.0.0.1 only). Records every request; tests read them via /__requests.
import http from 'node:http';

const PORT = 3918;
let requests = [];

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/__health') return void res.writeHead(200).end('ok');
    if (url.pathname === '/__requests') {
      if (req.method === 'DELETE') requests = [];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return void res.end(JSON.stringify(requests));
    }
    const body = Buffer.concat(chunks).toString('utf8');
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });

    if (url.pathname.startsWith('/cors/')) {
      const mode = url.pathname.slice(6);
      const pre = req.method === 'OPTIONS' && !!req.headers['access-control-request-method'];
      const h = { 'Content-Type': 'application/json' };
      if (mode === 'wildcard') {
        h['Access-Control-Allow-Origin'] = '*';
        if (pre) Object.assign(h, { 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE', 'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Token', 'Access-Control-Max-Age': '600' });
      }
      res.writeHead(pre ? 204 : 200, h);
      return void res.end(pre ? undefined : '{"ok":true}');
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Mock': 'yes' });
    res.end(JSON.stringify({ method: req.method, url: req.url, body }));
  });
});

server.listen(PORT, '127.0.0.1', () => console.log(`mock api on http://127.0.0.1:${PORT}`));
const stop = () => server.close(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
