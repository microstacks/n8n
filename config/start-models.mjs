import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

// Reuse the upstream Models image's App Server version on ARM64 and AMD64.
const version = '0.180.0';
const runtime = '/models-state/runtime/codex-' + version + '-' + process.arch;
if (!existsSync(join(runtime, '.ready'))) {
  mkdirSync(runtime, { recursive: true });
  const install = spawnSync('npm', ['install', '--prefix', runtime, '--ignore-scripts',
    '--no-audit', '--no-fund', '--save-exact', '@openai/codex@' + version], {
    timeout: 180000, stdio: 'inherit',
  });
  if (install.status !== 0) throw new Error('Could not install the pinned Codex runtime');
  const check = spawnSync(join(runtime, 'node_modules/.bin/codex'), ['--version'], { stdio: 'inherit' });
  if (check.status !== 0) throw new Error('Could not start the pinned Codex runtime');
  writeFileSync(join(runtime, '.ready'), '');
}
if (!existsSync('/opt/models-codex')) symlinkSync(runtime, '/opt/models-codex', 'dir');

const folder = mkdtempSync('/tmp/n8n-models-');
const files = JSON.parse(gunzipSync(Buffer.from(process.env.MODELS_WEBUI_BUNDLE, 'base64')).toString());
for (const name of ['codex-admission.mjs', 'codex-device.mjs', 'codex-tools.mjs', 'local-connect.mjs',
  'model-preferences.mjs', 'models-setup-page.mjs', 'provider-connections.mjs', 'server.mjs']) {
  writeFileSync(join(folder, name), files[name], { mode: 0o600 });
}
const { serveLocalModels } = await import(pathToFileURL(join(folder, 'local-connect.mjs')));
const { assistantScope, createAssistantModels } = await import('data:text/javascript;base64,' + process.env.N8N_ASSISTANT_MODELS);
const token = process.env.N8N_ASSISTANT_SERVICE_TOKEN;
const bind = process.env.BIND_ADDRESS || '127.0.0.1';
const host = bind.includes(':') ? '[' + bind + ']' : bind;
serveLocalModels(process.env, undefined, undefined, req => assistantScope(token, req));
createAssistantModels({ token, upstream: 'http://' + host + ':8789' }).listen(8790, bind);
