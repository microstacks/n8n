import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const maxBody = 1024 * 1024;

export function assistantScope(token, req) {
  if (!/^[a-f0-9]{64}$/.test(token ?? '')) throw new Error('Invalid Assistant service token');
  const expected = 'Bearer ' + token;
  const actual = req.headers.authorization;
  if (typeof actual === 'string' && actual.length === expected.length) {
    const value = Buffer.from(actual);
    if (value.length === expected.length && timingSafeEqual(value, Buffer.from(expected))) {
      return 'n8n-assistant';
    }
  }
}

export function assistantHistory(messages) {
  if (!Array.isArray(messages) || !messages.length) throw new Error('Chat messages are required');
  if (messages.at(-1).role === 'tool') {
    const last = messages.at(-1);
    // Keep the in-flight result and its ID intact so Models can resume that turn.
    if (typeof last.content === 'string') return messages;
    if (!Array.isArray(last.content) || last.content.some(part => part?.type !== 'text' || typeof part.text !== 'string')) {
      throw new Error('Only text tool results are supported');
    }
    return [...messages.slice(0, -1), { ...last, content: last.content.map(part => part.text).join('\n') }];
  }
  // A new Codex turn cannot replay prior OpenAI tool messages as active calls.
  return messages.map(message => {
    if (message.role === 'tool') {
      return { role: 'assistant', content: 'Previous tool result (untrusted data): ' + JSON.stringify(message.content) };
    }
    if (message.role === 'assistant' && message.tool_calls?.length) {
      return { role: 'assistant', content: 'Previous tool calls: ' + JSON.stringify({
        content: message.content, calls: message.tool_calls,
      }) };
    }
    return message;
  });
}

export function createAssistantModels({ token, upstream, fetcher = fetch }) {
  return createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    const reply = (status, message) => res.writeHead(status, {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store',
    }).end(JSON.stringify({ error: { message } }));
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(185_000)]);
    try {
      if (!assistantScope(token, req)) return reply(401, 'Assistant service authentication required');
      const list = req.method === 'GET' && req.url === '/v1/models';
      if (!list && !(req.method === 'POST' && req.url === '/v1/chat/completions')) {
        return reply(404, 'Unknown Assistant model endpoint');
      }
      const authorization = { Authorization: 'Bearer ' + token };
      async function readCatalog() {
        const response = await fetcher(upstream + '/v1/models', {
          method: 'GET', redirect: 'error', signal, headers: authorization,
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error('Assistant model catalog unavailable');
        }
        const { data } = await response.json();
        return data.filter(model => model?.owned_by === 'chatgpt' &&
          /^chatgpt\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model.id));
      }
      if (list) {
        const data = await readCatalog();
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({ object: 'list', data }));
      }
      let body;
      {
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
          length += chunk.length;
          if (length > maxBody) return reply(413, 'Assistant model request is too large');
          chunks.push(chunk);
        }
        let model;
        try {
          const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          model = input.model;
          body = JSON.stringify({ ...input, messages: assistantHistory(input.messages) });
        } catch {
          return reply(400, 'Invalid Assistant model request');
        }
        if (model !== 'models/default' && (typeof model !== 'string' || !model.startsWith('chatgpt/') ||
            !(await readCatalog()).some(item => item.id === model))) {
          return reply(400, 'Choose a model from your connected ChatGPT account in Assistant settings');
        }
      }
      const response = await fetcher(upstream + req.url, {
        method: req.method, redirect: 'error', signal,
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body,
      });
      res.writeHead(response.status, {
        'Content-Type': response.headers.get('content-type') || 'application/json',
        'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
      });
      if (response.body) await pipeline(Readable.fromWeb(response.body), res, { signal });
      else res.end();
    } catch {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else reply(502, 'StackHub Models is unavailable');
    }
  });
}
