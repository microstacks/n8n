import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { sandboxEnvironment } from '../config/start-n8n.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--docker-host' || !args[1])) {
  console.error('Usage: node scripts/configure-assistant-sandbox.mjs [--docker-host ENDPOINT] < sandbox.json');
  process.exit(2);
}

let settings;
try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const env = sandboxEnvironment(input);
  settings = {
    url: env.N8N_SANDBOX_SERVICE_URL,
    key: env.N8N_SANDBOX_SERVICE_API_KEY,
    searchUrl: env.N8N_INSTANCE_AI_SEARXNG_URL,
  };
} catch {
  console.error('Expected a sandbox HTTPS URL, tenant key, and an optional HTTPS searchUrl');
  process.exit(2);
}

const writeConfig = `import os, sys, tempfile
with tempfile.NamedTemporaryFile(dir='/settings', delete=False) as output:
    output.write(sys.stdin.buffer.read())
    output.flush()
    os.fsync(output.fileno())
    os.fchown(output.fileno(), 1000, 1000)
    os.fchmod(output.fileno(), 0o600)
os.replace(output.name, '/settings/sandbox.json')`;
const docker = spawnSync('docker', [
  ...(args.length ? ['--host', args[1]] : []),
  'run', '--rm', '-i', '--network', 'none',
  '--mount', 'type=volume,source=n8n-assistant-sandbox,target=/settings',
  'python:3.12-alpine', 'python3', '-c', writeConfig,
], { input: JSON.stringify(settings) + '\n', stdio: ['pipe', 'inherit', 'inherit'] });
if (docker.status !== 0) {
  console.error('Could not configure the Assistant sandbox volume');
  process.exitCode = 1;
}
