// kit/hq-query-gate/cli — `eln hq query <argv…>`: the same question through this HQ's gate (nexus `GET /hq/q` on loopback), so an HQ
// caller (fed kpi · els side serve · a loop body · a shell) rides the shared read model too. Any miss (nexus down · not a gate
// query · a claim · busy) runs the real command here — the answer is always the CLI's.
import { spawnSync } from 'node:child_process';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../nexus/default-port.js';
import { HQ_QUERY_PATH } from './index.js';

export async function runHqQueryCli(argv: readonly string[], opts: { seat?: string; base?: string; timeoutMs?: number } = {}): Promise<number> {
  const seat = (opts.seat ?? process.env.ELANOUS_TRACK ?? '').trim();
  const base = opts.base ?? process.env.ELANOUS_HQ_GATE_URL ?? `http://127.0.0.1:${DEFAULT_NEXUS_HTTP_PORT}`;
  const url = new URL(HQ_QUERY_PATH, base);
  if (seat) url.searchParams.set('seat', seat);
  for (const a of argv) url.searchParams.append('a', a);
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 6_000) });
    const code = r.headers.get('x-eln-exit');
    if (r.status === 200 && code !== null && /^\d+$/.test(code)) {
      process.stdout.write(await r.text());
      const err = r.headers.get('x-eln-stderr-b64');
      if (err) process.stderr.write(Buffer.from(err, 'base64').toString('utf8'));
      if (process.env.ELANOUS_HQ_WRAPPER_TRACE) process.stderr.write(`eln hq query: HQ gate (age ${r.headers.get('x-eln-age-ms') ?? '?'} ms · ${r.headers.get('x-eln-source') ?? '?'})\n`);
      return Number(code);
    }
  } catch { /* nexus down or slow → the real command below */ }
  const entry = process.argv[1];
  if (!entry) return 2;
  const res = spawnSync(process.execPath, [entry, ...argv], { stdio: 'inherit', env: { ...process.env, ...(seat ? { ELANOUS_TRACK: seat } : {}) } });
  return res.status ?? 1;
}
