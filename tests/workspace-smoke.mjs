import assert from 'node:assert/strict';

// Run inside the n8n test vector. This exercises only the sandbox, not GPT.
const timeout = () => AbortSignal.timeout(30000);
const available = await fetch('http://127.0.0.1:17374/secrets', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(['assistant-token']),
  signal: timeout(),
});
assert.equal(available.status, 200, 'local secret service');
const token = (await available.json())['assistant-token'];
assert.match(token, /^[0-9a-f]{64}$/);
const base = 'http://127.0.0.1:18080';
const request = (path, options = {}) => fetch(base + path, {
  ...options, signal: timeout(), headers: { 'X-Api-Key': token, ...options.headers },
});
const workspaces = [];
async function expectStatus(response, status, label) {
  if (response.status !== status) {
    const message = (await response.text()).slice(0, 250);
    assert.fail(label + ': HTTP ' + response.status + ' (' + message + ')');
  }
}
async function create() {
  const response = await request('/sandboxes', {
    method: 'POST', body: '{"ephemeral":true}', headers: { 'Content-Type': 'application/json' },
  });
  await expectStatus(response, 201, 'new workspace');
  const workspace = await response.json();
  assert.equal(workspace.egress, 'none');
  workspaces.push(workspace.id);
  return '/sandboxes/' + workspace.id;
}

try {
  const unauthorized = await fetch(base + '/sandboxes', { signal: timeout() });
  assert.equal(unauthorized.status, 401);
  await expectStatus(await request('/healthz'), 200, 'Stack controller health');
  const first = await create();
  const file = '?path=%2Fhome%2Fuser%2Fworkspace%2Fbridge-check.txt';
  await expectStatus(await request(first + '/files' + file, {
    method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: 'workspace-ok\n',
  }), 200, 'file upload');
  const run = await request(first + '/executions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'cat /home/user/workspace/bridge-check.txt', timeout_ms: 5000 }),
  });
  await expectStatus(run, 200, 'command stream');
  assert.match(run.headers.get('content-type'), /application\/x-ndjson/);
  const events = (await run.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events.filter(event => event.type === 'stdout').map(event => event.data).join(''), 'workspace-ok\n');
  assert.equal(events.at(-1).exit_code, 0);
  const second = await create();
  assert.equal((await request(second + '/files/content' + file)).status, 404, 'another workspace cannot see the file');
  console.log('Private adapter: authenticated, created separate workers, transferred a file and ran a command.');
} finally {
  for (const id of workspaces) {
    const path = '/sandboxes/' + id;
    assert.equal((await request(path, { method: 'DELETE' })).status, 204, 'worker cleanup');
    assert.equal((await request(path)).status, 404, 'removed workspace is unavailable');
  }
  if (workspaces.length) console.log('All test workers cleaned up.');
}
