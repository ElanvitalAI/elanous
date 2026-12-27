// A slow outside thread: collect after cleanup starts cannot find its deleted capsule.
let cleaning = false;
self.onmessage = ({ data }: MessageEvent<{ t: string; id: number; method?: string; input?: { ref?: string }; ref?: string }>) => {
  if (data.t === 'spawn') return postMessage({ t: 'done', id: data.id, value: { ref: data.input?.ref ?? 'one' } });
  if (data.method === 'cleanup') {
    if (data.ref === 'broken') return postMessage({ t: 'done', id: data.id, error: 'cleanup failed' });
    cleaning = true;
    setTimeout(() => postMessage({ t: 'done', id: data.id, value: { report: { ok: true }, last: { summary: 'finished' } } }), 100);
  } else if (data.method === 'collect') {
    postMessage(cleaning ? { t: 'done', id: data.id, error: 'no collect for capsule one' } : { t: 'done', id: data.id, value: { summary: 'working' } });
  }
};
