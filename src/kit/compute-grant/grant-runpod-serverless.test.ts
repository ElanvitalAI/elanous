import { expect, test } from 'bun:test';
import { convertPhoto } from '../../ux-sim/sim-world/simkit/grant-runpod-image-to-3d.js';
import { loadGrantPolicy } from './policy.js';

test('the photo job uses Serverless and the other jobs retain the relay body limit', () => {
  const policy = loadGrantPolicy();
  expect(policy.jobs['image-to-3d']?.provider).toBe('runpod-serverless');
  expect(policy.relay.maxBodyBytes).toBe(65536);
  expect(policy.jobs['gpu-probe']?.maxBodyBytes).toBeUndefined();
  expect(policy.jobs['text-to-3d']?.maxBodyBytes).toBeUndefined();
});

test('a maximum-size photo uses preview, reserves before submission and settles execution milliseconds', async () => {
  const r = await convertPhoto('complete', true);
  expect(r).toMatchObject({
    status: 200, held: 166667, committed: 30100, inputMatches: true, secretFree: true,
    // 출처: 내부 문서 `COMPUTE-GRANT` (GRANT-MESHY-GLB-KEEP single GLB per run)
    providerAuthenticated: true, secretReads: 1, files: 1, mime: 'model/gltf-binary',
    unauthorized: 401, seatOwned: 403, // 출처: files.ts GrantFiles.serve seat authorization contract
    downloaded: '676c54460200000018000000040000004a534f4e7b7d2020',
    ledger: [
      { kind: 'hold', delta_micros: -166667 },
      { kind: 'settle', delta_micros: -30100 },
      { kind: 'release', delta_micros: 136567 },
    ],
    calls: [
      'POST /v2/fixture-endpoint/run',
      'GET /v2/fixture-endpoint/status/fixture-job',
      'GET /v2/fixture-endpoint/status/fixture-job',
    ],
  });
  expect(r.output.output?.modelUrl).toMatch(/^http:\/\/relay\.test\/v1\/grant\/files\/run_[a-f0-9]+$/);
  expect(r.output.output?.modelUrl).toBe(r.output.output?.fileUrl);
});

test('a legacy RunPod grant runs the photo job on Serverless and keeps the GLB', async () => {
  const r = await convertPhoto('complete', true, 'runpod');
  expect(r).toMatchObject({
    grantProvider: 'runpod', status: 200, held: 166667, committed: 30100, inputMatches: true,
    providerAuthenticated: true, mime: 'model/gltf-binary',
    files: 1, // 출처: 내부 문서 `COMPUTE-GRANT` (GRANT-MESHY-GLB-KEEP single GLB per run)
    downloaded: '676c54460200000018000000040000004a534f4e7b7d2020',
    ledger: [
      { kind: 'hold', delta_micros: -166667 },
      { kind: 'settle', delta_micros: -30100 },
      { kind: 'release', delta_micros: 136567 },
    ],
  });
  expect(r.calls[0]).toBe('POST /v2/fixture-endpoint/run');
  expect(r.output.output?.fileUrl).toMatch(/^http:\/\/relay\.test\/v1\/grant\/files\/run_[a-f0-9]+$/);
});

test('a Meshy grant cannot run the photo job even when the job is on its allow-list', async () => {
  expect(await convertPhoto('complete', false, 'meshy')).toMatchObject({
    grantProvider: 'meshy', status: 403, output: { error: { code: 'job-not-allowed' } },
    calls: [], secretReads: 0, committed: 0,
    files: 0, // 출처: 내부 문서 `COMPUTE-GRANT` §3c (only allowed jobs reach the provider).
  });
});

for (const mode of ['failed', 'timeout', 'canceled', 'bad-gzip', 'not-glb', 'worker-key'] as const) {
  test(`${mode}: cancels, releases once and keeps no file`, async () => {
    const r = await convertPhoto(mode);
    expect(r).toMatchObject({
      status: 502, files: 0, committed: 0, secretFree: true,
      ledger: [
        { kind: 'hold', delta_micros: -166667 },
        { kind: 'settle', delta_micros: 0 },
        { kind: 'release', delta_micros: 166667 },
      ],
    });
    expect(r.calls.at(-1)).toBe('POST /v2/fixture-endpoint/cancel/fixture-job');
    expect(r.calls.filter(call => call.includes('/cancel/'))).toHaveLength(1);
  });
}

test('a decoded photo above the cap makes zero upstream calls', async () => {
  const r = await convertPhoto('oversized');
  expect(r).toMatchObject({ status: 502, files: 0, committed: 0, calls: [] });
});

test('an unconfigured Serverless endpoint does not read the key, hold or call RunPod', async () => {
  expect(await convertPhoto('unconfigured')).toMatchObject({
    status: 501, output: { error: { code: 'job-not-ready' } }, calls: [], ledger: [], secretReads: 0,
  });
});

test('the other job still rejects bodies above 65536 bytes', async () => {
  expect(await convertPhoto('other-job')).toMatchObject({ status: 403, calls: [], ledger: [], secretReads: 0 });
  expect(await convertPhoto('other-job-at-limit')).toMatchObject({ status: 502, calls: ['POST Meshy'], secretReads: 1 });
});

// 대표 12-13 «운영 값은 원장/오버레이 · 값 바꾸려 PR 금지» — the Serverless rate ceiling is this relay host's operating value: the class
// endpoint's pool (ADA_24 · RTX 4090 $1.34/h) is above the packaged default 1, so the host overlay sets the ceiling next to its rate.
test('the host overlay sets the Serverless rate ceiling (packaged default unchanged · clamped by host_max_usd_per_hour) and the hold follows it', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { holdMicros } = await import('./policy.js');
  const dir = mkdtempSync(join(tmpdir(), 'grant-overlay-'));
  const prev = process.env.ELANOUS_GRANT_RELAY_LOCAL;
  const withOverlay = (yaml: string) => { const f = join(dir, `o-${Math.random().toString(36).slice(2)}.yaml`); writeFileSync(f, yaml); process.env.ELANOUS_GRANT_RELAY_LOCAL = f; return loadGrantPolicy(); };
  try {
    delete process.env.ELANOUS_GRANT_RELAY_LOCAL;
    const packaged = loadGrantPolicy();
    const base = packaged.jobs['image-to-3d']!.maxUsdPerHour;
    const raised = withOverlay('relay:\n  runpod_serverless: { endpoint: ep-class, usd_per_hour: 1.34, max_usd_per_hour: 1.4 }\n');
    expect(raised.runpodServerlessHost).toEqual({ endpoint: 'ep-class', usdPerHour: 1.34 });
    expect(raised.jobs['image-to-3d']!.maxUsdPerHour).toBe(1.4);
    expect(holdMicros(raised.jobs['image-to-3d']!)).toBe(Math.ceil((raised.jobs['image-to-3d']!.maxSeconds / 3600) * 1.4 * 1e6));
    expect(raised.jobs['text-to-3d']!.maxUsdPerHour).toBe(packaged.jobs['text-to-3d']!.maxUsdPerHour); // only Serverless jobs
    const kept = withOverlay('relay:\n  runpod_serverless: { endpoint: ep-class, usd_per_hour: 1.34 }\n');
    expect(kept.jobs['image-to-3d']!.maxUsdPerHour).toBe(base); // no overlay ceiling → packaged default (the 1.34 rate stays above it: not runnable)
    const typo = withOverlay('relay:\n  runpod_serverless: { endpoint: ep-class, usd_per_hour: 1.34, max_usd_per_hour: 140 }\n');
    expect(typo.jobs['image-to-3d']!.maxUsdPerHour).toBe(packaged.jobs['image-to-3d']!.hostMaxUsdPerHour as number); // clamped by the policy's host_max_usd_per_hour
  } finally {
    if (prev === undefined) delete process.env.ELANOUS_GRANT_RELAY_LOCAL; else process.env.ELANOUS_GRANT_RELAY_LOCAL = prev;
  }
});
