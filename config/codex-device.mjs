import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { ApiError } from './server.mjs';
import { codexTools, createToolTurn } from './codex-tools.mjs';
import { createTurnAdmission } from './codex-admission.mjs';

const version = '0.180.0';
const verificationUrl = 'https://auth.openai.com/codex/device';
const loginTimeout = 15 * 60_000;
const cliEnv = { PATH: dirname(process.execPath) + ':/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' };
const modelPattern = /^[A-Za-z0-9_.:-]{1,200}$/;
const textRoles = new Set(['user', 'assistant', 'system', 'developer']);
const textParts = new Set(['text', 'input_text', 'output_text']);

function textHistory(messages) {
  const unsupported = () => new ApiError(400, 'This ChatGPT connection supports text chat, not attachments or tool results.');
  if (!Array.isArray(messages) || !messages.length) throw unsupported();
  const history = [];
  for (const message of messages) {
    const role = message?.role;
    if (!textRoles.has(role) || message.tool_calls?.length || message.function_call) throw unsupported();
    let content = message.content;
    if (Array.isArray(content)) {
      content = content.map(part => {
        if (!textParts.has(part?.type) || (typeof part.text !== 'string' && !(role === 'assistant' && part.text == null))) throw unsupported();
        return part.text ?? '';
      }).join('\n');
    }
    // A failed or cancelled WebUI reply may leave an empty assistant message in history.
    if (role === 'assistant' && (content == null || (typeof content === 'string' && !content.trim()))) continue;
    if (typeof content !== 'string') throw unsupported();
    history.push({ role, content });
  }
  if (!history.length) throw unsupported();
  return history;
}

function openRpc(binary, args, home, cwd) {
  const child = spawn(binary, [...args, 'app-server', '--stdio',
    '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'plugins',
    '--disable', 'hooks', '--disable', 'multi_agent_v2', '--disable', 'apply_patch_freeform',
    '-c', 'web_search="disabled"', '-c', 'cli_auth_credentials_store="file"',
    '-c', 'forced_login_method="chatgpt"', '-c', 'analytics.enabled=false', '-c', 'history.persistence="none"',
  ], { cwd, stdio: ['pipe', 'pipe', 'ignore'], env: { ...cliEnv, HOME: home, CODEX_HOME: home, RUST_LOG: 'off' } });
  const pending = new Map();
  let nextId = 0, stopped = false;
  const rpc = {
    onEvent: () => {},
    onStop: () => {},
    onTool: () => false,
    stop() {
      if (stopped) return;
      stopped = true;
      child.kill('SIGTERM');
      for (const { reject, timer } of pending.values()) {
        clearTimeout(timer);
        reject(new Error('Codex App Server stopped.'));
      }
      pending.clear();
      rpc.onStop();
    },
    async ready() {
      await rpc.request('initialize', { clientInfo: { name: 'microstacks_models', title: 'Microstacks Models', version: '1.0.0' },
        capabilities: { experimentalApi: true } });
      send({ method: 'initialized' });
    },
    request(method, params = {}, timeout = 15_000) {
      if (stopped) return Promise.reject(new Error('Codex App Server unavailable.'));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Codex App Server timed out.'));
        }, timeout);
        pending.set(id, { resolve, reject, timer });
        send({ id, method, params });
      });
    },
  };
  function send(message) { if (!stopped) child.stdin.write(JSON.stringify(message) + '\n'); }
  for (const event of ['exit', 'error']) child.once(event, rpc.stop);
  child.stdin.on('error', rpc.stop);
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    try {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) {
        const handled = message.method === 'item/tool/call' && rpc.onTool(message.params, result => send({ id: message.id, result }));
        if (!handled) send({ id: message.id, error: { code: -32601, message: 'This request is not an allowed app tool.' } });
      } else if (message.method) rpc.onEvent(message.method, message.params);
      else if (pending.has(message.id)) {
        const request = pending.get(message.id);
        pending.delete(message.id);
        clearTimeout(request.timer);
        if (message.error) request.reject(new Error('Codex App Server rejected the request.'));
        else request.resolve(message.result);
      }
    } catch { rpc.stop(); }
  });
  return rpc;
}

export function createCodexDevice({ issuer, directory, binary, binaryArgs = [], fetcher = fetch, local = false }) {
  const home = join(directory, 'account');
  const cwd = join(directory, 'workspace');
  const packageDir = join(directory, 'runtime-' + version);
  const device = randomBytes(32).toString('base64url');
  let runtime, setup, currentGrant, relay, result, attempt, timer, cached, activeCommand;
  let connected = false, polling = false, shuttingDown = false, restoring, localBusy = false, textActive = false;
  const textQueue = [];
  const turns = new Set();
  const admission = createTurnAdmission(turns);
  const signInRequired = () => new ApiError(401, local ? 'Connect ChatGPT at /models/connect.' : 'Connect ChatGPT in StackHub My Models.');

  function releaseText() {
    const next = textQueue.shift();
    if (next) next.run();
    else textActive = false;
  }

  function waitForText(signal) {
    signal.throwIfAborted();
    if (!textActive) { textActive = true; return; }
    if (textQueue.length >= 4) throw new ApiError(429, 'Too many ChatGPT requests are waiting. Please retry shortly.');
    return new Promise((resolve, reject) => {
      const next = { run() { signal.removeEventListener('abort', abort); resolve(); } };
      const abort = () => {
        const index = textQueue.indexOf(next);
        if (index !== -1) textQueue.splice(index, 1);
        reject(signal.reason);
      };
      textQueue.push(next);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  async function executable() {
    if (binary) return binary;
    const path = join(packageDir, 'node_modules', '.bin', 'codex');
    if (await access(path).then(() => true, () => false)) return path;
    await mkdir(packageDir, { recursive: true, mode: 0o700 });
    const install = spawn('npm', ['install', '--prefix', packageDir, '--ignore-scripts', '--no-audit', '--no-fund', '--no-progress',
      '--save-exact', '@openai/codex@' + version], { stdio: 'ignore', env: { ...cliEnv, HOME: directory },
      signal: AbortSignal.timeout(180_000) });
    const [status] = await once(install, 'exit');
    if (status !== 0) throw new Error('Codex App Server installation failed.');
    await access(path);
    return path;
  }

  async function getRuntime() {
    if (!setup) {
      setup = (async () => {
        await mkdir(home, { recursive: true, mode: 0o700 });
        await mkdir(cwd, { recursive: true, mode: 0o700 });
        const command = await executable();
        if (shuttingDown || (!local && !currentGrant)) throw new Error('Deployment session ended.');
        const rpc = openRpc(command, binaryArgs, home, cwd);
        runtime = rpc;
        rpc.onStop = () => {
          if (runtime !== rpc) return;
          runtime = undefined;
          setup = undefined;
          cached = undefined;
          for (const turn of turns) {
            if (turn.runtime === rpc) turn.reject(new Error('Codex App Server stopped.'));
          }
          if (attempt) stopAttempt('failed');
        };
        rpc.onEvent = (method, params) => {
          if (method === 'account/login/completed' && params?.loginId === attempt?.loginId && attempt) {
            const ok = params.success === true;
            if (ok) connected = true;
            cached = undefined;
            stopAttempt(ok ? 'connected' : 'failed');
          } else if (method === 'account/updated') cached = undefined;
          for (const turn of turns) {
            if (turn.runtime === rpc) turn.event(method, params);
          }
        };
        rpc.onTool = (params, reply) => {
          for (const turn of turns) {
            if (turn.runtime === rpc && turn.tool?.(params, reply)) return true;
          }
          return false;
        };
        try { await rpc.ready(); }
        catch (failure) { rpc.stop(); throw failure; }
        return rpc;
      })().catch(error => { setup = undefined; throw error; });
    }
    return setup;
  }

  function stopAttempt(status) {
    if (!attempt) return;
    result = { id: attempt.id, status };
    clearTimeout(timer);
    attempt = undefined;
  }

  async function readAccount() {
    const rpc = await getRuntime();
    connected = (await rpc.request('account/read', { refreshToken: false }))?.account?.type === 'chatgpt';
    return rpc;
  }

  async function perform(command) {
    if (!command || !['start', 'cancel', 'disconnect'].includes(command.action)) return;
    const { action, id } = command;
    if (turns.size) { result = { id, status: 'failed' }; return; }
    try {
      if (action === 'cancel') {
        const loginId = attempt?.loginId;
        stopAttempt('idle');
        if (loginId) await runtime?.request('account/login/cancel', { loginId }, 3000).catch(() => runtime?.stop());
        result = { id, status: 'idle' };
        return;
      }
      const rpc = await readAccount();
      if (activeCommand !== id) return;
      if (action === 'disconnect') {
        if (connected) await rpc.request('account/logout');
        connected = false;
        cached = undefined;
        result = { id, status: 'idle' };
        return;
      }
      if (connected) { result = { id, status: 'connected' }; return; }
      const login = await rpc.request('account/login/start', { type: 'chatgptDeviceCode' }, 30_000);
      if (activeCommand !== id) {
        if (typeof login?.loginId === 'string') await rpc.request('account/login/cancel', { loginId: login.loginId }, 3000).catch(() => rpc.stop());
        return;
      }
      if (login?.type !== 'chatgptDeviceCode' || login.verificationUrl !== verificationUrl ||
          typeof login.loginId !== 'string' || !/^[a-zA-Z0-9-]{4,32}$/.test(login.userCode ?? '')) throw new Error('Invalid device code.');
      attempt = { id, loginId: login.loginId };
      result = { id, status: 'pending', code: login.userCode };
      timer = setTimeout(() => {
        const loginId = attempt?.loginId;
        stopAttempt('failed');
        if (loginId) void rpc.request('account/login/cancel', { loginId }, 3000).catch(() => rpc.stop());
      }, loginTimeout);
      timer.unref();
    } catch { if (activeCommand === id) result = { id, status: 'failed' }; }
  }

  async function poll() {
    if (polling || !currentGrant) return;
    polling = true;
    const grant = currentGrant;
    const sent = result;
    try {
      const response = await fetcher(issuer + '/api/my-models/app/device/chatgpt/poll', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + grant },
        body: JSON.stringify({ device, connected, result: sent }),
      });
      if (currentGrant !== grant) { await response.body?.cancel(); return; }
      if (response.status === 401) { detach(grant); await response.body?.cancel(); return; }
      if (!response.ok) { await response.body?.cancel(); return; }
      if (result === sent) result = undefined;
      const data = await response.json();
      if (data.command && data.command.id !== activeCommand) {
        activeCommand = data.command.id;
        result = { id: activeCommand, status: 'starting' };
        void perform(data.command);
      }
    } catch { /* Retry a temporary relay failure on the next heartbeat. */ }
    finally { polling = false; }
  }

  function attach(grant) {
    if (local || !grant || shuttingDown) return;
    currentGrant = grant;
    if (!relay) {
      relay = setInterval(() => { void poll(); }, 2500);
      relay.unref();
      // Existing account files stay in the deployment; never read out tokens.
      void access(join(home, 'auth.json')).then(() => readAccount()).catch(() => {});
    }
    void poll();
  }

  function detach(grant) {
    if (grant && currentGrant !== grant) return;
    currentGrant = undefined;
    clearInterval(relay);
    relay = undefined;
    runtime?.stop();
    clearTimeout(timer);
    attempt = undefined;
    result = undefined;
    activeCommand = undefined;
    connected = false;
  }

  function restoreLocal() {
    if (!local) return;
    if (!restoring) {
      // Codex owns the credential file; Models only checks whether it exists.
      restoring = access(join(home, 'auth.json')).then(() => readAccount()).catch(() => {});
    }
    return restoring;
  }

  async function localStatus() {
    if (!local) throw new Error('Local ChatGPT controls are disabled.');
    await restoreLocal();
    return { connected, status: result?.status ?? 'idle', ...(result?.status === 'pending' && {
      userCode: result.code, verificationUrl,
    }) };
  }

  async function localAction(action) {
    if (!local || !['start', 'cancel', 'disconnect'].includes(action)) throw new Error('Unsupported local ChatGPT action.');
    if (localBusy || turns.size || textActive || (attempt && action === 'start')) throw new ApiError(409, 'Another ChatGPT operation is in progress.');
    localBusy = true;
    try {
      await restoreLocal();
      activeCommand = randomUUID();
      result = { id: activeCommand, status: 'starting' };
      await perform({ id: activeCommand, action });
      return localStatus();
    } finally { localBusy = false; }
  }

  async function catalog() {
    await restoreLocal();
    if (!connected) return [];
    if (cached?.expires > Date.now()) return cached.models;
    const rpc = await getRuntime();
    let cursor, entries = [];
    for (let page = 0; page < 5; page++) {
      const data = await rpc.request('model/list', { includeHidden: false, limit: 100, ...(cursor && { cursor }) });
      entries = entries.concat((data?.data ?? []).filter(item => !item.hidden && typeof item.model === 'string' && modelPattern.test(item.model)));
      cursor = data.nextCursor;
      if (!cursor) break;
    }
    const models = entries.map(entry => ({ id: 'chatgpt/' + entry.model, name: entry.displayName || entry.model,
      object: 'model', created: 0, owned_by: 'chatgpt', ...(entry.isDefault === true && { recommended: true }) }));
    cached = { models, expires: Date.now() + 300_000 };
    return models;
  }

  async function complete(body, model, res, signal, toolScope) {
    if (toolScope) return runCompletion(body, model, res, signal, toolScope);
    await waitForText(signal);
    try {
      signal.throwIfAborted();
      return await runCompletion(body, model, res, signal);
    } finally { releaseText(); }
  }

  async function runCompletion(body, model, res, signal, toolScope) {
    await restoreLocal();
    if (!connected) throw signInRequired();
    if (toolScope && Array.isArray(body.messages) && body.messages.at(-1)?.role === 'tool') {
      for (const turn of turns) {
        if (!turn.matches?.(body, model, toolScope)) continue;
        const slot = await admission.wait(signal, true);
        try {
          return await turn.resume(body, model, toolScope, res, signal);
        } finally { slot.release(); }
      }
      throw new ApiError(409, 'No active ChatGPT tool call matches this request.');
    }
    if (attempt || localBusy) throw new ApiError(429, 'ChatGPT sign-in is in progress. Please retry shortly.');
    // Only a trusted private client can register tools. Optional WebUI tools
    // still do not affect a plain chat.
    const optional = choice => choice == null || choice === 'auto' || choice === 'none';
    if (!optional(body.tool_choice) || !optional(body.function_call)) {
      throw new ApiError(400, 'This ChatGPT connection cannot run a required tool.');
    }
    const input = textHistory(body.messages);
    if (!(await catalog()).some(entry => entry.id === 'chatgpt/' + model)) throw new ApiError(404, 'ChatGPT model is unavailable.');
    const format = body.response_format;
    const outputSchema = format?.type === 'json_schema' ? format.json_schema?.schema : undefined;
    if (format && format.type !== 'text' && (!outputSchema || typeof outputSchema !== 'object' || Array.isArray(outputSchema) ||
        outputSchema.type !== 'object' || JSON.stringify(outputSchema).length > 65_536)) {
      throw new ApiError(400, 'Use text or an object JSON schema with this ChatGPT connection.');
    }
    const slot = await admission.wait(signal);
    try {
      signal.throwIfAborted();
      if (!connected) throw signInRequired();
      if (attempt || localBusy) throw new ApiError(429, 'ChatGPT sign-in is in progress. Please retry shortly.');
      const rpc = await getRuntime();
      signal.throwIfAborted();
      if (attempt || localBusy) throw new ApiError(429, 'ChatGPT sign-in is in progress. Please retry shortly.');
      const tools = toolScope && body.tools !== undefined && body.tool_choice !== 'none' && !outputSchema
        ? codexTools(body) : [];
      return await executeTurn({ rpc, slot, body, input, model, toolScope, tools, outputSchema, res, signal });
    } finally { slot.release(); }
  }

  async function executeTurn({ rpc, slot, body, input, model, toolScope, tools, outputSchema, res, signal }) {
    // A failed cleanup must not stop the shared app server while a different
    // request owns an active thread on it.
    const stopWhenIdle = () => {
      if (runtime === rpc && [...turns].filter(turn => turn.runtime === rpc).length <= 1) rpc.stop();
    };
    if (tools.length) {
      const active = createToolTurn({ rpc: { request: rpc.request, stop: stopWhenIdle },
        cwd, model, scope: toolScope, body: { ...body, messages: input }, tools, done: () => admission.forget(active) });
      active.runtime = rpc;
      slot.track(active);
      return active.start(res, signal);
    }
    let threadId, turnId, content = '';
    let resolve, reject;
    const finished = new Promise((yes, no) => { resolve = yes; reject = no; });
    void finished.catch(() => {});
    const stream = body.stream === true;
    const base = { id: 'chatcmpl-' + randomUUID(), created: Math.floor(Date.now() / 1000), model: body.model };
    const chunk = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({
      ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n');
    const active = { runtime: rpc, reject, event(method, event) {
      if (!threadId || event?.threadId !== threadId) return;
      if (method === 'item/agentMessage/delta' && typeof event.delta === 'string' && !signal.aborted) {
        content += event.delta;
        if (content.length > 262_144) { reject(new Error('ChatGPT reply exceeded the size limit.')); return; }
        if (stream) chunk({ content: event.delta });
      } else if (method === 'turn/completed') {
        if (event.turn?.status === 'completed') resolve();
        else reject(new Error('ChatGPT could not complete this reply.'));
      }
    } };
    slot.track(active);
    const abort = () => reject(new Error('ChatGPT reply was interrupted.'));
    signal.addEventListener('abort', abort, { once: true });
    let done = false;
    try {
      signal.throwIfAborted();
      const result = await rpc.request('thread/start', { cwd, model, approvalPolicy: 'never', sandbox: 'read-only',
        ephemeral: true, developerInstructions: 'Answer the supplied conversation directly. Do not use tools or inspect files.' });
      threadId = result.thread.id;
      if (stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
        chunk({ role: 'assistant' });
      }
      signal.throwIfAborted();
      const started = await rpc.request('turn/start', { threadId, input: [{
        type: 'text', text: 'Respond to this chat transcript:\n' + JSON.stringify(input), textElements: [],
      }], ...(outputSchema && { outputSchema }) });
      turnId = started.turn.id;
      await finished;
      done = true;
    } finally {
      signal.removeEventListener('abort', abort);
      if (!done && threadId && turnId) await rpc.request('turn/interrupt', { threadId, turnId }, 3000).catch(stopWhenIdle);
      else if (!done && threadId) stopWhenIdle();
      if (threadId && runtime === rpc) await rpc.request('thread/unsubscribe', { threadId }, 3000).catch(stopWhenIdle);
      admission.forget(active);
    }
    if (res.destroyed || signal.aborted) return;
    if (stream) { chunk({}, 'stop'); res.end('data: [DONE]\n\n'); }
    else res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    }));
  }

  return { attach, detach, catalog, complete, localAction, localStatus, shutdown() { shuttingDown = true; detach(); } };
}
