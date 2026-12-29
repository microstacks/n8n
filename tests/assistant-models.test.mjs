import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { assistantHistory, assistantScope, createAssistantModels } from '../config/assistant-models.mjs';
import { sandboxEnvironment } from '../config/start-n8n.mjs';
import picker from '../config/assistant-picker.cjs';

const token = 'a'.repeat(64);
const authorization = 'Bearer ' + token;

async function unpackModels(t) {
  const manifest = JSON.parse(await readFile(new URL('../models/.block', import.meta.url)));
  const payload = manifest.env.find(({ key }) => key === 'MODELS_WEBUI_BUNDLE').value;
  const source = JSON.parse(gunzipSync(Buffer.from(payload, 'base64')));
  const dir = await mkdtemp(join(tmpdir(), 'n8n-tool-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(source)) {
    assert.match(name, /^[a-z-]+\.mjs$/);
    await writeFile(join(dir, name), content);
  }
  return dir;
}

test('only the deployment-local capability unlocks n8n tool calls', () => {
  assert.equal(assistantScope(token, { headers: { authorization } }), 'n8n-assistant');
  assert.equal(assistantScope(token, { headers: {} }), undefined);
  assert.equal(assistantScope(token, { headers: { authorization: 'Bearer ' + 'b'.repeat(64) } }), undefined);
  assert.equal(assistantScope(token, { headers: { authorization: 'Bearer ' + 'a'.repeat(63) + '\u00e9' } }), undefined);
});

test('maintains active tool result IDs and converts old tool history into text', () => {
  const messages = [
    { role: 'user', content: 'Build a workflow' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1' }] },
    { role: 'tool', content: [{ type: 'text', text: 'Draft created' }], tool_call_id: 'call_1' },
  ];
  assert.deepEqual(assistantHistory(messages).at(-1), {
    role: 'tool', content: 'Draft created', tool_call_id: 'call_1',
  });
  const fresh = assistantHistory([...messages, { role: 'user', content: 'Make another one' }]);
  assert.equal(fresh[1].role, 'assistant');
  assert.match(fresh[2].content, /untrusted data.*Draft created/);
  assert.ok(fresh.every(message => message.role !== 'tool' && !message.tool_calls));
});

test('forwards only authenticated assistant traffic and preserves streamed tool calls', async t => {
  let requests = 0;
  const events = 'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_example"}]}}]}\n\ndata: [DONE]\n\n';
  const server = createAssistantModels({
    token, upstream: 'http://private-models',
    fetcher: async (url, options) => {
      requests++;
      assert.equal(url, 'http://private-models/v1/chat/completions');
      assert.equal(options.headers.Authorization, authorization);
      const body = JSON.parse(options.body);
      assert.equal(body.model, 'models/default');
      assert.equal(body.tools[0].function.name, 'create_workflow');
      return new Response(events, { headers: { 'Content-Type': 'text/event-stream' } });
    },
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await fetch(base + '/v1/models')).status, 401);
  assert.equal((await fetch(base + '/v1/responses', { method: 'POST', headers: { authorization } })).status, 404);
  const response = await fetch(base + '/v1/chat/completions', {
    method: 'POST', headers: { authorization }, body: JSON.stringify({
      model: 'models/default', messages: [{ role: 'user', content: 'Create a draft' }],
      tools: [{ type: 'function', function: { name: 'create_workflow' } }], stream: true,
    }),
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), events);
  assert.equal(requests, 1);
});

test('lists only connected ChatGPT models and keeps explicit choices separate from the default', async t => {
  const chosen = { id: 'chatgpt/second', name: 'Second', owned_by: 'chatgpt' };
  const used = [];
  const server = createAssistantModels({ token, upstream: 'http://private-models',
    fetcher: async (url, options) => {
      assert.equal(options.headers.Authorization, authorization);
      if (url.endsWith('/models')) return Response.json({ data: [chosen,
        { id: 'models/default', owned_by: 'chatgpt' }, { id: 'ollama/local', owned_by: 'ollama' },
      ] });
      used.push(JSON.parse(options.body).model);
      return Response.json({ ok: true });
    },
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const complete = model => fetch(base + '/v1/chat/completions', {
    method: 'POST', headers: { authorization }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Hi' }] }),
  });
  assert.deepEqual((await (await fetch(base + '/v1/models', { headers: { authorization } })).json()).data, [chosen]);
  assert.equal((await complete('chatgpt/unknown')).status, 400);
  assert.equal((await complete('ollama/local')).status, 400);
  assert.equal((await complete(chosen.id)).status, 200);
  assert.equal((await complete('models/default')).status, 200);
  assert.deepEqual(used, [chosen.id, 'models/default']);
});

test('unlocks only the Assistant model name and uses the native catalog options', async () => {
  class Settings {
    hasEnvironmentModelName() { return true; }
    buildAdminSettingsResponse(modelName) {
      return { modelName, envManaged: { model: { provider: true, baseUrl: true, apiKey: true, model: true } } };
    }
  }
  picker.patchSettings(Settings);
  const settings = new Settings();
  assert.equal(settings.hasEnvironmentModelName(), false);
  assert.deepEqual(settings.buildAdminSettingsResponse(null), { modelName: 'models/default',
    envManaged: { model: { provider: true, baseUrl: true, apiKey: true, model: false } } });
  assert.equal(settings.buildAdminSettingsResponse('chatgpt/second').modelName, 'chatgpt/second');
  class Catalog { getModels() {} }
  picker.patchCatalog(Catalog, async url => {
    assert.equal(url, 'http://127.0.0.1:18194/v1/models');
    return Response.json({ data: [{ id: 'chatgpt/second', name: 'Second' }] });
  });
  const { models } = await new Catalog().getModels();
  const options = Function('M', 'x', picker.patchAsset('function Oe(e,t){return M(x,e,t)}') + ';return Oe;')(
    () => [{ id: 'upstream-recommendation' }], [],
  );
  assert.deepEqual(options(models, ''), [
    { id: 'models/default', name: 'StackHub default', recommended: false },
    { id: 'chatgpt/second', name: 'Second', recommended: false },
  ]);
  assert.deepEqual(options({}, ''), [{ id: 'models/default', name: 'StackHub default', recommended: false }]);
  assert.throws(() => picker.patchAsset('unexpected asset'), /Unexpected.*bundle/);
});

test('puts a versioned picker import before the editor modules without changing the CSP nonce', () => {
  const script = '<script type="module" src="/assets/index.js"></script>';
  const html = picker.editorHtml('<head><meta property="csp-nonce" nonce="nonce-under-test">' + script + '</head>', 'picker-version.js');
  assert.match(html, /<head><script type="importmap" nonce="nonce-under-test">/);
  assert.ok(html.includes('"/assets/useInstanceAiConfiguration-XEnNlpl4.js":"/assets/picker-version.js"'));
  assert.ok(html.indexOf('type="importmap"') < html.indexOf(script));
  assert.throws(() => picker.editorHtml('<head></head>', 'picker-version.js'), /Missing.*CSP nonce/);
});

test('enables only a configured private sandbox, never the Docker daemon', () => {
  const key = 'tenant-test-token-not-a-secret';
  assert.deepEqual(sandboxEnvironment(), {});
  assert.deepEqual(sandboxEnvironment({
    url: 'https://sandbox.example.test/', key, searchUrl: 'https://search.example.test/',
  }), {
    N8N_INSTANCE_AI_SANDBOX_ENABLED: 'true',
    N8N_INSTANCE_AI_SANDBOX_PROVIDER: 'n8n-sandbox',
    N8N_SANDBOX_SERVICE_URL: 'https://sandbox.example.test',
    N8N_SANDBOX_SERVICE_API_KEY: key,
    N8N_INSTANCE_AI_SEARXNG_URL: 'https://search.example.test',
  });
  assert.throws(() => sandboxEnvironment({ url: 'http://sandbox.example.test', key }), /HTTPS/);
  assert.throws(() => sandboxEnvironment({ url: 'https://sandbox.example.test' }), /tenant key/);
});

test('the pinned Models bridge returns and resumes an n8n tool call', async t => {
  const dir = await unpackModels(t);
  const { codexTools, createToolTurn } = await import(pathToFileURL(join(dir, 'codex-tools.mjs')));
  const response = () => ({
    writableEnded: false,
    writeHead() { return this; },
    end(body) { this.body = JSON.parse(body); this.writableEnded = true; },
  });
  const signal = new AbortController().signal;
  const body = {
    model: 'chatgpt/example',
    messages: [{ role: 'user', content: 'Create a draft workflow' }],
    tools: [{ type: 'function', function: { name: 'create_workflow' } }],
  };
  let turn;
  let completed = false;
  const rpc = {
    async request(method, args) {
      if (method === 'thread/start') {
        assert.equal(args.sandbox, 'read-only');
        assert.equal(args.dynamicTools[0].name, 'create_workflow');
        return { thread: { id: 'thread-1' } };
      }
      if (method === 'turn/start') {
        setImmediate(() => turn.tool({
          threadId: 'thread-1', callId: 'tool-1', tool: 'create_workflow', arguments: { name: 'Draft' },
        }, result => {
          assert.equal(result.contentItems[0].text, 'Draft created');
          turn.event('item/agentMessage/delta', { threadId: 'thread-1', delta: 'Done.' });
          turn.event('turn/completed', { threadId: 'thread-1', turn: { status: 'completed' } });
        }));
        return { turn: { id: 'turn-1' } };
      }
      assert.equal(method, 'thread/unsubscribe');
    },
  };
  turn = createToolTurn({ rpc, cwd: dir, model: 'example', scope: 'n8n-assistant',
    body, tools: codexTools(body), done: () => { completed = true; } });
  const first = response();
  await turn.start(first, signal);
  const [call] = first.body.choices[0].message.tool_calls;
  assert.equal(call.function.name, 'create_workflow');
  const result = { ...body, messages: [...body.messages,
    { role: 'tool', tool_call_id: call.id, content: 'Draft created' }] };
  assert.throws(() => turn.resume(result, 'example', 'other-app', response(), signal), /tool call matches/);
  const final = response();
  await turn.resume(result, 'example', 'n8n-assistant', final, signal);
  assert.equal(final.body.choices[0].message.content, 'Done.');
  assert.ok(completed);
});

test('parked n8n tool turns do not block independent completions or exchange results', async t => {
  const dir = await unpackModels(t);
  const { createCodexDevice } = await import(pathToFileURL(join(dir, 'codex-device.mjs')));
  const { createModelsService } = await import(pathToFileURL(join(dir, 'server.mjs')));
  await mkdir(join(dir, 'account'));
  await writeFile(join(dir, 'account/auth.json'), '{}');
  const chatgpt = createCodexDevice({ directory: dir, local: true, binary: process.execPath,
    binaryArgs: [fileURLToPath(new URL('./codex-concurrency.fixture.mjs', import.meta.url))] });
  const server = createModelsService({ chatgpt, toolClient: req => req.headers.authorization }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); chatgpt.shutdown(); });
  const url = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
  const initial = [{ role: 'user', content: 'Check a draft workflow' }];
  const tools = [{ type: 'function', function: { name: 'check_draft', parameters: { type: 'object' } } }];
  async function send(messages, { auth = authorization, tool = true } = {}) {
    return fetch(url, { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5000), body: JSON.stringify({ model: 'chatgpt/fixture', messages, ...(tool && { tools }) }) });
  }
  async function choice(response) {
    assert.equal(response.status, 200);
    return (await response.json()).choices[0];
  }
  const first = (await choice(await send(initial))).message;
  const second = (await choice(await send(initial))).message;
  const others = [];
  for (let index = 0; index < 4; index++) others.push((await choice(await send(initial))).message);
  assert.equal(new Set([first, second, ...others].map(message => message.tool_calls[0].id)).size, 6);
  assert.equal((await choice(await send(initial, { auth: '', tool: false }))).message.content, 'Plain request completed');
  const resume = (message, content) => [...initial, message, {
    role: 'tool', tool_call_id: message.tool_calls[0].id, content,
  }];
  const result = resume(second, 'Second draft checked');
  assert.equal((await send(result, { auth: 'Bearer unrelated' })).status, 409);
  assert.equal((await choice(await send(result))).message.content, 'Second draft checked');
  assert.equal((await choice(await send(resume(first, 'First draft checked')))).message.content, 'First draft checked');
  const finished = await Promise.all(others.map(async message =>
    (await choice(await send(resume(message, message.tool_calls[0].id)))).message.content));
  assert.deepEqual(finished, others.map(message => message.tool_calls[0].id));
  assert.equal((await send(result)).status, 409);
});

test('queues bursts and lets continuations free retained turns before new work starts', async t => {
  const dir = await unpackModels(t);
  const { createTurnAdmission } = await import(pathToFileURL(join(dir, 'codex-admission.mjs')));
  const turns = new Set();
  const admission = createTurnAdmission(turns, { maxRunning: 1, maxRetained: 1 });
  const signal = new AbortController().signal;
  const first = await admission.wait(signal);
  const turn = {};
  first.track(turn);
  let nextStarted = false;
  const next = admission.wait(signal).then(slot => { nextStarted = true; return slot; });
  const abandoned = new AbortController();
  const cancel = admission.wait(abandoned.signal);
  abandoned.abort();
  await assert.rejects(cancel, { name: 'AbortError' });
  first.release();
  await Promise.resolve();
  assert.equal(nextStarted, false, 'the retained turn still owns its saved state');
  const continuation = await admission.wait(signal, true);
  admission.forget(turn);
  await Promise.resolve();
  assert.equal(nextStarted, false, 'continuation still owns the running slot');
  continuation.release();
  (await next).release();
  assert.equal(nextStarted, true);
  assert.equal(turns.size, 0);
});
