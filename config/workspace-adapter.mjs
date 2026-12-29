import { timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { pipeline } from 'node:stream';

const socketPath = '/tmp/stack-workspaces/control.sock';
const maxPending = 12;

if (process.argv[2] === 'relay') {
  const stream = net.connect(socketPath);
  process.stdin.pipe(stream);
  stream.pipe(process.stdout, { end: false });
  stream.on('close', () => { process.exitCode = 0; process.stdin.destroy(); });
  stream.on('error', () => { process.exitCode = 1; process.stdin.destroy(); });
} else {
  const token = process.env.STACK_WORKSPACE_TOKEN;
  if (!/^[a-f0-9]{64}$/.test(token ?? '')) throw new Error('Workspace service token is unavailable');
  const expected = Buffer.from(token);
  const ready = new Set();
  const waiters = new Set();
  const agent = new http.Agent({ keepAlive: true, maxSockets: 4, maxFreeSockets: 4 });
  agent.createConnection = (_options, callback) => {
    const stream = ready.values().next().value;
    if (stream) {
      ready.delete(stream);
      queueMicrotask(() => callback(null, stream));
      return;
    }
    const entry = { callback, timer: setTimeout(() => {
      waiters.delete(entry);
      callback(new Error('Stack workspace controller is unavailable'));
    }, 8000) };
    waiters.add(entry);
  };

  mkdirSync('/tmp/stack-workspaces', { recursive: true, mode: 0o700 });
  rmSync(socketPath, { force: true });
  const bridge = net.createServer(stream => {
    stream.on('error', () => {});
    stream.once('close', () => ready.delete(stream));
    const waiter = waiters.values().next().value;
    if (waiter) {
      waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.callback(null, stream);
    } else if (ready.size < 4) {
      ready.add(stream);
    } else {
      stream.destroy();
    }
  });
  bridge.listen(socketPath, () => chmodSync(socketPath, 0o600));

  let pending = 0;
  http.createServer({ requestTimeout: 30000, headersTimeout: 10000 }, (req, res) => {
    const reply = (status, error) => res.writeHead(status, {
      'Content-Type': 'application/json',
    }).end(JSON.stringify({ error, code: status }));
    const presented = Buffer.from(req.headers['x-api-key'] ?? '');
    if (!(req.method === 'GET' && req.url === '/healthz') &&
        (presented.length !== expected.length || !timingSafeEqual(expected, presented))) {
      return reply(401, 'Workspace access denied');
    }
    if (pending >= maxPending) return reply(429, 'Too many workspace requests');
    pending++;
    res.once('close', () => pending--);
    const headers = {};
    for (const header of ['content-type', 'content-length']) {
      if (req.headers[header]) headers[header] = req.headers[header];
    }
    const upstream = http.request({ agent, host: 'stack-workspace-controller', path: req.url,
      method: req.method, headers, timeout: 245000 }, response => {
      res.writeHead(response.statusCode, response.headers);
      pipeline(response, res, () => {});
    });
    upstream.once('timeout', () => upstream.destroy());
    upstream.once('error', () => {
      if (!res.headersSent) reply(503, 'Stack workspace controller is unavailable');
      else res.destroy();
    });
    res.once('close', () => upstream.destroy());
    req.pipe(upstream);
  }).listen(18080, process.env.BIND_ADDRESS || '127.0.0.1');
}
