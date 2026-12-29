'use strict';

class StackHubModels {
  description = {
    displayName: 'StackHub Models',
    name: 'stackHubModels',
    group: [],
    version: 1,
    description: 'Send a prompt to the default model selected in StackHub Models',
    defaults: { name: 'StackHub Models' },
    inputs: ['main'],
    outputs: ['main'],
    properties: [{
      displayName: 'Prompt',
      name: 'prompt',
      type: 'string',
      typeOptions: { rows: 4 },
      default: '',
      required: true,
    }],
  };

  async execute() {
    const output = [];
    const input = this.getInputData();
    for (let index = 0; index < input.length; index++) {
      const prompt = this.getNodeParameter('prompt', index);
      if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Enter a prompt.');
      const response = await fetch(process.env.STACKHUB_MODELS_URL + '/chat/completions', {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'models/default',
          messages: [{ role: 'user', content: prompt }],
          stream: false,
        }),
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if ([401, 403, 404, 409].includes(response.status)) {
          throw new Error('Open /models and connect or select a default model.');
        }
        throw new Error('StackHub Models returned HTTP ' + response.status + '.');
      }
      const result = await response.json();
      const text = result.choices?.[0]?.message?.content;
      if (typeof text !== 'string') throw new Error('The selected model did not return text.');
      output.push({ json: { text, model: result.model }, pairedItem: { item: index } });
    }
    return [output];
  }
}

module.exports = { StackHubModels };
