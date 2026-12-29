import { createInterface } from 'node:readline';

const write = message => process.stdout.write(JSON.stringify(message) + '\n');
const threads = new Map();
let serial = 0;

function complete(threadId, text) {
  write({ method: 'item/agentMessage/delta', params: { threadId, delta: text } });
  write({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  const reply = value => write({ id, result: value });
  switch (method) {
    case 'initialize': reply({}); break;
    case 'initialized': break;
    case 'account/read': reply({ account: { type: 'chatgpt' } }); break;
    case 'model/list': reply({ data: [{ model: 'fixture' }] }); break;
    case 'thread/start': {
      const key = 'fixture-' + ++serial;
      threads.set(key, Boolean(params.dynamicTools?.length));
      reply({ thread: { id: key } });
      break;
    }
    case 'turn/start':
      reply({ turn: { id: params.threadId + '-turn' } });
      if (threads.get(params.threadId)) {
        write({ id: 'tool:' + params.threadId, method: 'item/tool/call', params: {
          threadId: params.threadId, callId: 'check', tool: 'check_draft', arguments: {},
        } });
      } else complete(params.threadId, 'Plain request completed');
      break;
    case 'turn/interrupt': reply({}); break;
    case 'thread/unsubscribe': threads.delete(params.threadId); reply({}); break;
    default:
      if (typeof id === 'string' && id.startsWith('tool:') && result?.success) {
        complete(id.slice(5), result.contentItems[0].text);
      }
  }
}
