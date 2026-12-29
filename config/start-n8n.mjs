import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

export function sandboxEnvironment(settings) {
  if (settings === undefined) return {};
  function httpsEndpoint(value) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error('Assistant service URLs must use HTTPS without embedded credentials');
    }
    return url.href.replace(/\/$/, '');
  }
  if (typeof settings.key !== 'string' || !/^[\x21-\x7e]{16,512}$/.test(settings.key)) {
    throw new Error('A private sandbox tenant key is required');
  }
  return {
    N8N_INSTANCE_AI_SANDBOX_ENABLED: 'true',
    N8N_INSTANCE_AI_SANDBOX_PROVIDER: 'n8n-sandbox',
    N8N_SANDBOX_SERVICE_URL: httpsEndpoint(settings.url),
    N8N_SANDBOX_SERVICE_API_KEY: settings.key,
    ...(settings.searchUrl && { N8N_INSTANCE_AI_SEARXNG_URL: httpsEndpoint(settings.searchUrl) }),
  };
}

async function defaultSearchPreference(env) {
  const require = createRequire(realpathSync('/usr/local/bin/n8n'));
  const { Client } = require('pg');
  const db = new Client({
    host: env.DB_POSTGRESDB_HOST, port: Number(env.DB_POSTGRESDB_PORT),
    user: env.DB_POSTGRESDB_USER, password: env.DB_POSTGRESDB_PASSWORD,
    database: env.DB_POSTGRESDB_DATABASE, connectionTimeoutMillis: 2000,
    statement_timeout: 2000,
  });
  try {
    await db.connect();
    const result = await db.query('SELECT to_regclass($1) AS name', ['settings']);
    if (!result.rows[0].name) return 'migrating';
    // Match the pinned n8n settings repository, but never overwrite a saved
    // admin decision or configure a search provider behind the user's back.
    const insert = await db.query(
      'INSERT INTO settings ("key", value, "loadOnStartup") VALUES ($1, $2, true) ON CONFLICT ("key") DO NOTHING',
      ['instanceAi.settings', JSON.stringify({ searchDisabled: true })],
    );
    return insert.rowCount ? 'set' : 'existing';
  } finally {
    await db.end();
  }
}

if (process.env.N8N_CUSTOM_EXTENSIONS) {
  const dir = process.env.N8N_CUSTOM_EXTENSIONS;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'StackHubModels.node.js'), process.env.STACKHUB_MODELS_NODE);
  let settings;
  try {
    settings = JSON.parse(readFileSync('/run/n8n-assistant/sandbox.json', 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Cannot read the Assistant sandbox configuration');
  }
  const env = { ...process.env, ...sandboxEnvironment(settings) };
  const preload = join(dir, 'assistant-picker.cjs');
  if (env.STACKHUB_ASSISTANT_PICKER) {
    writeFileSync(preload, Buffer.from(env.STACKHUB_ASSISTANT_PICKER, 'base64'));
  }
  let preference;
  if (!env.N8N_INSTANCE_AI_SEARXNG_URL && !env.INSTANCE_AI_BRAVE_SEARCH_API_KEY) {
    try {
      preference = await defaultSearchPreference(env);
    } catch {
      preference = 'migrating';
    }
  }
  let stopping = false;
  let restarting = false;
  let child;
  function start() {
    const command = env.STACKHUB_ASSISTANT_PICKER
      ? ['--require', preload, '/usr/local/bin/n8n', 'start'] : ['/usr/local/bin/n8n', 'start'];
    child = spawn(process.execPath, command, { stdio: 'inherit', env });
    child.once('error', () => { process.exitCode = 1; });
    child.once('exit', (status, signal) => {
      if (!stopping && restarting) {
        restarting = false;
        start();
      } else {
        stopping = true;
        process.exitCode = status ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1);
      }
    });
  }
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => { stopping = true; child?.kill(signal); });
  }
  start();
  if (preference === 'migrating') {
    // On a fresh database n8n creates the settings table. Reload the Assistant
    // once if it has already begun reading settings before this default is set.
    for (let attempt = 0; !stopping && attempt < 90; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (stopping) break;
      const state = await defaultSearchPreference(env).catch(() => 'migrating');
      if (state === 'set') {
        const port = env.N8N_PORT || '5678';
        for (let wait = 0; !stopping && wait < 180; wait++) {
          const ready = await fetch('http://127.0.0.1:' + port + '/healthz/readiness', {
            signal: AbortSignal.timeout(2000),
          }).then(response => response.ok, () => false);
          if (ready && !stopping) {
            restarting = true;
            child.kill('SIGTERM');
            break;
          }
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
        break;
      }
      if (state === 'existing') break;
    }
  }
}
