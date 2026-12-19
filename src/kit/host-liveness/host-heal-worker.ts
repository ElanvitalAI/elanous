import { runLiveHealBatch, type HealWorkerMessage, type LiveHealInput } from './host-heal-act.js';

const send = (message: HealWorkerMessage) => self.postMessage(message);
self.addEventListener('message', ({ data }: MessageEvent<Omit<LiveHealInput, 'post'>>) => {
  try {
    const results = runLiveHealBatch({ ...data, post: (...mail) => { send({ mail }); return null; } });
    send({ results });
  } catch (error) { send({ error: String(error) }); }
});
