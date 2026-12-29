'use strict';

const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const templateFiles = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { createRequire, registerHooks } = require('node:module');
const { homedir } = require('node:os');
const { dirname, join } = require('node:path');
const { fileURLToPath } = require('node:url');

const defaultModel = 'models/default';
const endpoint = 'http://127.0.0.1:18194/v1';
const asset = 'useInstanceAiConfiguration-XEnNlpl4.js';
const modelOptions = 'function Oe(e,t){return M(x,e,t)}';

function patchAsset(source) {
  if (source.split(modelOptions).length !== 2) throw new Error('Unexpected n8n Assistant picker bundle');
  return source.replace(modelOptions, 'function Oe(e,t){return (e?.stackhub??[{id:`models/default`,name:`StackHub default`}]).map(e=>({...e,recommended:!1}))}');
}

function editorHtml(page, filename) {
  const nonce = /<meta property="csp-nonce" nonce="([^"<>&]+)">/.exec(page)?.[1];
  if (!nonce) throw new Error('Missing n8n editor CSP nonce placeholder');
  const imports = JSON.stringify({ imports: { ['/assets/' + asset]: '/assets/' + filename } });
  // Register the mapping before the editor imports any modules. Reuse n8n's
  // per-request nonce without changing its content security policy.
  return page.replace('<head>', '<head><script type="importmap" nonce="' + nonce + '">' + imports + '</script>');
}

function patchSettings(Service) {
  const proto = Service.prototype;
  const build = proto.buildAdminSettingsResponse;
  if (typeof build !== 'function' || typeof proto.hasEnvironmentModelName !== 'function') {
    throw new Error('Unexpected n8n Assistant settings module');
  }
  // Keep the environment's custom/provider transport and its fallback, but let
  // n8n save and resolve the name using its regular admin settings repository.
  proto.hasEnvironmentModelName = () => false;
  proto.buildAdminSettingsResponse = function (...args) {
    const settings = build.apply(this, args);
    settings.envManaged.model.model = false;
    settings.modelName ??= defaultModel;
    return settings;
  };
}

function patchCatalog(Service, fetcher = fetch) {
  if (typeof Service.prototype.getModels !== 'function') throw new Error('Unexpected n8n Assistant catalog module');
  Service.prototype.getModels = async () => {
    const stackhub = [{ id: defaultModel, name: 'StackHub default' }];
    try {
      const result = await fetcher(endpoint + '/models', {
        redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { Authorization: 'Bearer ' + process.env.N8N_INSTANCE_AI_MODEL_API_KEY },
      });
      if (result.ok) {
        for (const { id, name } of (await result.json()).data) {
          if (/^chatgpt\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id)) {
            stackhub.push({ id, name: typeof name === 'string' && name ? name : id });
          }
        }
      } else await result.body?.cancel();
    } catch { /* Keep the default selectable if the provider catalog is unavailable. */ }
    return { models: { stackhub, anthropic: [], openai: [], openrouter: [] } };
  };
}

function install() {
  const cliRequire = createRequire('/usr/local/lib/node_modules/n8n/bin/n8n');
  const editor = dirname(cliRequire.resolve('n8n-editor-ui'));
  const assets = join(process.env.N8N_USER_FOLDER || homedir(), '.cache/n8n/public/assets');
  mkdirSync(assets, { recursive: true });
  const source = patchAsset(readFileSync(join(editor, 'dist/assets', asset), 'utf8'));
  const versionedAsset = asset.replace(/\.js$/, '-stackhub-' + createHash('sha256').update(source).digest('hex').slice(0, 12) + '.js');
  writeFileSync(join(assets, versionedAsset), source);
  const editorIndex = join(dirname(assets), 'index.html');
  const readFile = templateFiles.readFile;
  templateFiles.readFile = async function (path, ...args) {
    const content = await readFile.call(this, path, ...args);
    return path === editorIndex && typeof content === 'string' ? editorHtml(content, versionedAsset) : content;
  };
  const targets = {
    'instance-ai-settings.service.js': ['patchSettings', 'InstanceAiSettingsService'],
    'instance-ai-model-catalog.service.js': ['patchCatalog', 'InstanceAiModelCatalogService'],
  };
  // These are server modules from the pinned image; n8n still owns auth,
  // permissions, verification, and persistence for the Assistant settings.
  registerHooks({ load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.startsWith('file:') || !url.includes('/dist/modules/instance-ai/')) return result;
    const target = targets[fileURLToPath(url).split('/').pop()];
    if (!target) return result;
    const [patch, name] = target;
    const source = readFileSync(fileURLToPath(url), 'utf8');
    return { ...result, source: source + '\nrequire(' + JSON.stringify(__filename) + ').' +
      patch + '(module.exports.' + name + ');\n' };
  } });
}

module.exports = { patchAsset, editorHtml, patchSettings, patchCatalog };
if (process.env.N8N_INSTANCE_AI_MODEL_URL === endpoint && process.env.STACKHUB_ASSISTANT_PICKER) install();
