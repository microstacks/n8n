import { ApiError } from './server.mjs';

export function createTurnAdmission(turns, { maxRunning = 4, maxRetained = 12, maxWaiting = 24 } = {}) {
  let running = 0;
  let starting = 0;
  const waiting = [];

  function drain() {
    while (running < maxRunning) {
      // A resumed tool consumes a running slot, but already has retained state.
      let index = waiting.findIndex(entry => entry.resume);
      if (index < 0 && turns.size + starting < maxRetained && waiting.length) index = 0;
      if (index < 0) return;
      const [entry] = waiting.splice(index, 1);
      entry.signal.removeEventListener('abort', entry.abort);
      running++;
      let reserved = !entry.resume;
      if (reserved) starting++;
      let released = false;
      entry.resolve({
        track(turn) {
          if (!reserved || released) throw new Error('No reserved ChatGPT turn');
          reserved = false;
          starting--;
          turns.add(turn);
        },
        release() {
          if (released) return;
          released = true;
          if (reserved) starting--;
          running--;
          drain();
        },
      });
    }
  }

  return {
    wait(signal, resume = false) {
      signal.throwIfAborted();
      // Make room for already-started tool turns to drain even during a burst.
      if (waiting.length >= maxWaiting + (resume ? maxRetained : 0)) {
        throw new ApiError(429, 'The ChatGPT request queue is full. Please retry shortly.');
      }
      return new Promise((resolve, reject) => {
        const entry = { signal, resume, resolve, abort() {
          const index = waiting.indexOf(entry);
          if (index !== -1) waiting.splice(index, 1);
          reject(signal.reason);
          drain();
        } };
        waiting.push(entry);
        signal.addEventListener('abort', entry.abort, { once: true });
        drain();
      });
    },
    forget(turn) {
      if (turns.delete(turn)) drain();
    },
  };
}
