'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { StackHubModels } = require('../config/StackHubModels.node.js');

const execute = prompt => StackHubModels.prototype.execute.call({
  getInputData: () => [{}],
  getNodeParameter: () => prompt,
});

test('n8n sends a prompt to the private default model without credentials', async t => {
  const previous = process.env.STACKHUB_MODELS_URL;
  process.env.STACKHUB_MODELS_URL = 'http://127.0.0.1:18193/v1';
  t.after(() => {
    if (previous === undefined) delete process.env.STACKHUB_MODELS_URL;
    else process.env.STACKHUB_MODELS_URL = previous;
  });
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:18193/v1/chat/completions');
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), {
      model: 'models/default',
      messages: [{ role: 'user', content: 'Hello' }],
      stream: false,
    });
    return Response.json({ model: 'chatgpt/example', choices: [{ message: { content: 'Hi' } }] });
  });
  assert.deepEqual(await execute('Hello'), [[{
    json: { text: 'Hi', model: 'chatgpt/example' }, pairedItem: { item: 0 },
  }]]);
  assert.equal(fetch.mock.callCount(), 1);
});

test('a missing default model points to the shared setup page', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 409 }));
  await assert.rejects(execute('Hello'), /Open \/models/);
});
