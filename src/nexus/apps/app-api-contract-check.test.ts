import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadNexusAppHost } from './app-host.js';
import { createAppSiteDeployRoute, verifyBuiltAppRealHostContract } from './app-site-deploy.js';
import { handleAppActionRequest } from './app-actions.js';
import { parseAppManifest, type AppManifest } from './app-contract.js';
import { compareAppApiVersions, planAppApiRoleChecks } from './app-api-contract-check.js';

const manifest = `apiVersion: elanous.app/v0
slug: role-matrix
title: Role matrix
frontend: { kind: static-export }
tables: { notes: {} }
roles:
  owner: { via: nexus-session }
  viewer: { via: share-link }
  public: { via: public-read }
rpc:
  listNotes:
    sql: SELECT id FROM notes
    allow: [owner, viewer]
  publicStatus:
    sql: SELECT id FROM notes
    allow: [public]
actions:
  summarize: { builtin: summarize, input: { text: text }, output: { text: text }, uses: [cred:openai.api_key] }
credentials: [cred:openai.api_key]
`;

test('deployment rejects missing real app-host contract evidence despite simulation success', async () => {
  let published = 0;
  const route = createAppSiteDeployRoute({
    configuredPublicUserId: 'alice',
    resolveOwner: async () => ({ memberId: 'm1', userSlug: 'alice', plan: 'free', entitlements: {} }),
    verifySimulationReceipt: async () => true,
    createFromTemplate: async () => ({ appRoot: '/fixture' }),
    build: async () => ({ appRoot: '/fixture', verifyText: 'marker' }),
    publish: async () => { published += 1; },
    verify: async () => ({ status: 200, body: 'marker' }),
  });
  const response = await route(new Request('http://localhost/v1/apps/demo/deploy', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ templateId: 'test', simulationReceipt: 'passed' }),
  }));
  expect(response?.status).toBe(403);
  expect(published).toBe(0);
});

test('deployment does not publish when the source lock is lost during the real host check', async () => {
  let held = true;
  let published = 0;
  const route = createAppSiteDeployRoute({
    configuredPublicUserId: 'alice',
    resolveOwner: async () => ({ memberId: 'm1', userSlug: 'alice', plan: 'free', entitlements: {} }),
    createFromTemplate: async () => ({ appRoot: '/fixture' }),
    build: async () => ({ appRoot: '/fixture/out', verifyText: 'marker' }),
    verifyRealHostContract: async () => { held = false; return true; },
    withSourceLock: async (_slug, run) => run(() => { if (!held) throw new Error('lock lost'); }),
    publish: async () => { published += 1; },
    verify: async () => ({ status: 200, body: 'marker' }),
  });
  const response = await route(new Request('http://nexus.invalid/v1/apps/demo/deploy', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ templateId: 'next-app-lecture-scrap' }),
  }));
  expect(response?.status).toBe(502);
  expect(published).toBe(0);
});

test('deployment requires the server-side host check to pass before publishing', async () => {
  for (const outcome of ['pass', 'fail', 'error'] as const) {
    let published = 0;
    let checked = 0;
    const route = createAppSiteDeployRoute({
      configuredPublicUserId: 'alice',
      resolveOwner: async () => ({ memberId: 'm1', userSlug: 'alice', plan: 'free', entitlements: {} }),
      createFromTemplate: async () => ({ appRoot: '/fixture' }),
      build: async () => ({ appRoot: '/fixture/out', verifyText: 'marker' }),
      verifyRealHostContract: async ({ appSlug, source, build }) => {
        checked += 1;
        expect([appSlug, source.appRoot, build.appRoot]).toEqual(['demo', '/fixture', '/fixture/out']);
        if (outcome === 'error') throw new Error('host unavailable');
        return outcome === 'pass';
      },
      publish: async () => { published += 1; },
      verify: async () => ({ status: 200, body: 'marker' }),
    });
    const response = await route(new Request('http://localhost/v1/apps/demo/deploy', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: 'test' }),
    }));
    expect(response?.status).toBe(outcome === 'pass' ? 200 : outcome === 'fail' ? 403 : 502);
    expect(checked).toBe(1);
    expect(published).toBe(outcome === 'pass' ? 1 : 0);
  }
});

test('version compatibility rejects removed RPC and outputless action routes', () => {
  const previous: AppManifest = { ...implementationContract(), actions: { summarize: { builtin: 'summarize', output: {} } } };
  const current = { ...previous, rpc: { publicStatus: (previous.rpc as Record<string, unknown>).publicStatus }, actions: {} };
  expect(checkRecordedAppApiCalls(current, [
    { method: 'POST', path: '/rpc/publicStatus', role: 'anon', status: 200, response: { rows: [] } },
  ], previous).mismatches).toEqual([
    { path: '/rpc/@entry:0', reason: 'route-removed' },
    { path: '/actions/@entry:0', reason: 'route-removed' },
  ]);
});

test('version compatibility rejects deleted and changed response fields', () => {
  const previous = implementationContract();
  const changed = { ...previous, actions: { summarize: { builtin: 'summarize', output: { text: 'number' } } } };
  const removed = { ...previous, actions: { summarize: { builtin: 'summarize', output: {} } } };
  expect(checkRecordedAppApiCalls(previous, [validSummary], previous).ok).toBe(true);
  expect(checkRecordedAppApiCalls(changed, [{ ...validSummary, response: { ok: true, text: 12 } }], previous).mismatches)
    .toEqual([{ path: '/actions/@entry:0/output/@field:0', reason: 'field-type-changed' }]);
  expect(checkRecordedAppApiCalls(removed, [validSummary], previous).mismatches)
    .toEqual([{ path: '/actions/@entry:0/output/@field:0', reason: 'field-removed' }]);
});

test('APP-API-CONTRACT-CHECK role matrix covers every route and both allowed and denied roles', () => {
  const parsed = parseAppManifest(manifest);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  const cases = planAppApiRoleChecks(parsed.manifest);
  expect(cases).toHaveLength(12);
  expect(cases.every(item => item.method === 'POST')).toBe(true);
  expect(cases.filter(item => item.path === '/rpc/listNotes')).toEqual([
    { method: 'POST', path: '/rpc/listNotes', role: 'owner', auth: 'declared', expected: 'allow' },
    { method: 'POST', path: '/rpc/listNotes', role: 'viewer', auth: 'declared', expected: 'allow' },
    { method: 'POST', path: '/rpc/listNotes', role: 'anon', auth: 'anonymous', expected: 'deny' },
    { method: 'POST', path: '/rpc/listNotes', role: '__undeclared_role__', auth: 'undeclared', expected: 'deny' },
  ]);
  expect(cases.filter(item => item.auth === 'undeclared')).toHaveLength(3);
  expect(cases.filter(item => item.auth === 'undeclared').every(item => item.expected === 'deny')).toBe(true);
  expect(cases.find(item => item.path === '/rpc/publicStatus' && item.role === 'anon')?.expected).toBe('allow');
  expect(cases.filter(item => item.path === '/actions/summarize' && item.expected === 'allow').map(item => item.role)).toEqual(['owner']);
  expect(planAppApiRoleChecks(parsed.manifest)).toEqual(cases);
});

test('APP-API-CONTRACT-CHECK rejects a role absent from generated security schemes', () => {
  const parsed = parseAppManifest(manifest);
  if (!parsed.ok) throw new Error('fixture must parse');
  const broken = { ...parsed.manifest, roles: { owner: { via: 'nexus-session' } } };
  expect(() => planAppApiRoleChecks(broken)).toThrow('invalid role allow-list');
});


import { checkCompleteAppApiMatrix, checkRecordedAppApiCalls, createAppApiCallRecorder, type RecordedAppApiCall } from './app-api-contract-check.js';

test('recorder returns independent mutable snapshots for world evidence', () => {
  const recorder = createAppApiCallRecorder();
  recorder.record({ method: 'POST', path: '/rpc/listNotes', role: 'owner', status: 200, response: { rows: [] } });
  const snapshot: RecordedAppApiCall[] = recorder.calls();
  snapshot.length = 0;
  expect(recorder.calls()).toHaveLength(1);
});
test('recorder evidence cannot be changed through recorded calls or returned snapshots', () => {
  const recorder = createAppApiCallRecorder();
  const response = { rows: [{ id: 1 }] };
  const call: RecordedAppApiCall = { method: 'POST', path: '/rpc/listNotes', role: 'owner', status: 200, response };
  recorder.record(call);
  response.rows[0]!.id = 2;
  const first = recorder.calls();
  (first[0]!.response as { rows: Array<{ id: number }> }).rows[0]!.id = 3;
  expect(recorder.calls()[0]?.response).toEqual({ rows: [{ id: 1 }] });
});
import { createFakeAppHost } from '../../ux-sim/fake-app-host.js';
import { createFakeAppDbWorld } from '../../ux-sim/fake-app-db-world.js';

const simRpcManifest = `apiVersion: elanous.app/v0
slug: sim-contract
title: Simulation contract
frontend: { kind: static-export }
tables:
  notes:
    columns:
      id: { type: int, primary: true }
roles:
  owner: { via: nexus-session }
  viewer: { via: share-link }
rpc:
  lookup:
    sql: SELECT id FROM notes WHERE id = :id
    params: { id: { type: int } }
    allow: [owner, viewer]
  privateLookup:
    sql: SELECT id FROM notes WHERE id = :id
    params: { id: { type: int } }
    allow: [owner]
`;

test('real app host RPC role matrix, response and injection outcomes are observed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-api-contract-host-'));
  const appDir = join(root, 'sim-contract');
  mkdirSync(join(appDir, 'out'), { recursive: true });
  writeFileSync(join(appDir, 'out', 'index.html'), '<main>contract fixture</main>');
  writeFileSync(join(appDir, 'app.yaml'), simRpcManifest.replace('kind: static-export', 'kind: static-export, out: out'));
  const loaded = loadNexusAppHost(root, undefined, {
    dir: join(root, 'auth'), databaseDirectory: join(root, 'db'),
    key: 'app-api-contract-test-signing-key-at-least-32-bytes',
  });
  try {
    expect(loaded.issues).toEqual([]);
    const appHost = loaded.appHost;
    const owner = `__Host-app-session=${appHost.issueOwnerSession('sim-contract', 'owner-1').sessionToken}`;
    const invitation = appHost.issueInvitation('sim-contract', 'owner-1', undefined, 'viewer');
    const accepted = await appHost.handle(new Request(`http://sim-contract.app.localhost/__auth/accept?token=${encodeURIComponent(invitation.token)}`, {
      headers: { host: 'sim-contract.app.localhost' },
    }));
    expect(accepted?.status).toBe(303);
    const viewer = accepted?.headers.get('set-cookie')?.split(';', 1)[0];
    if (!viewer) throw new Error('viewer session not issued');
    const send = async (path: string, cookie: string | undefined, id: unknown = 1) => {
      const response = await appHost.handle(new Request(`http://sim-contract.app.localhost${path}`, {
        method: 'POST', headers: { host: 'sim-contract.app.localhost', origin: 'http://sim-contract.app.localhost',
          'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify({ params: { id } }),
      }));
      if (!response) throw new Error('host did not handle request');
      return response;
    };
    const observations: Array<{ path: string; role: string; status: number; body: unknown }> = [];
    for (const name of ['lookup', 'privateLookup']) {
      for (const [role, cookie] of [
        ['owner', owner], ['viewer', viewer], ['anon', undefined],
        ['__undeclared_role__', '__Host-app-session=invalid'],
      ] as const) {
        const response = await send(`/rpc/${name}`, cookie);
        observations.push({ path: `/rpc/${name}`, role, status: response.status, body: await response.json() });
      }
    }
    expect(observations.map(({ status }) => status)).toEqual([200, 200, 401, 401, 200, 403, 401, 401]);
    expect(observations[0]?.body).toEqual({ rows: [] });
    const parsed = parseAppManifest(simRpcManifest);
    if (!parsed.ok) throw new Error('fixture must parse');
    const calls = observations.map(({ path, role, status, body }) =>
      ({ method: 'POST', path, role, status, response: body }));
    expect(checkCompleteAppApiMatrix(parsed.manifest, calls).ok).toBe(true);
    const incomplete = checkCompleteAppApiMatrix(parsed.manifest, calls.slice(1));
    expect(incomplete.ok).toBe(false);
    expect(incomplete.missing).toEqual([
      { method: 'POST', path: '/rpc/lookup', role: 'owner', auth: 'declared', expected: 'allow' },
    ]);
    expect(checkCompleteAppApiMatrix(parsed.manifest, [{ ...calls[0]!, status: 500 }, ...calls.slice(1)]).ok).toBe(false);
    const recorder = createAppApiCallRecorder();
    const recordedHost = recorder.capture(request => appHost.handle(request), 'owner');
    const recordedResponse = await recordedHost(new Request('http://sim-contract.app.localhost/__rpc/lookup', {
      method: 'POST', headers: { host: 'sim-contract.app.localhost', origin: 'http://sim-contract.app.localhost',
        'content-type': 'application/json', cookie: owner },
      body: JSON.stringify({ params: { id: 1 } }),
    }));
    expect(recordedResponse?.status).toBe(200);
    expect(recorder.calls()).toEqual([{ method: 'POST', path: '/rpc/lookup', role: 'owner', status: 200, response: { rows: [] } }]);
    // Mutate the response actually returned by the host, not a separate mock response.
    const brokenResponse = { ...calls[0]!, response: { ...(calls[0]!.response as object), rows: 'not-an-array' } };
    expect(checkRecordedAppApiCalls(parsed.manifest, [brokenResponse]).mismatches).toEqual([
      { path: '/calls/0/response/rows', reason: 'response-type' },
    ]);
    expect(checkRecordedAppApiCalls(parsed.manifest, [{ ...calls[0]!, status: 401 }]).ok).toBe(false);
    expect(checkRecordedAppApiCalls(parsed.manifest, [{ ...calls[2]!, status: 500 }]).ok).toBe(false);
    const injectionOutcomes: Array<{ endpoint: string; role: string; status: number; body: unknown }> = [];
    for (const endpoint of ['lookup', 'privateLookup']) {
      for (const [role, cookie] of [['owner', owner], ['viewer', viewer], ['anon', undefined]] as const) {
        const response = await send(`/rpc/${endpoint}`, cookie, '1 OR 1=1');
        injectionOutcomes.push({ endpoint, role, status: response.status, body: await response.json() });
      }
    }
    const injectionRecorder = createAppApiCallRecorder();
    const capturedAttack = injectionRecorder.capture(request => appHost.handle(request), 'owner', 'injection');
    const attackResponse = await capturedAttack(new Request('http://sim-contract.app.localhost/rpc/lookup', {
      method: 'POST', headers: { host: 'sim-contract.app.localhost', origin: 'http://sim-contract.app.localhost',
        'content-type': 'application/json', cookie: owner },
      body: JSON.stringify({ params: { id: '1 OR 1=1' } }),
    }));
    expect(attackResponse?.status).toBe(400);
    expect(injectionRecorder.calls()).toEqual([{
      method: 'POST', path: '/rpc/lookup', role: 'owner', status: 400,
      response: { error: 'invalid-rpc-request' }, kind: 'injection',
    }]);
    expect(injectionRecorder.check(parsed.manifest).ok).toBe(true);
    const injectionCalls: RecordedAppApiCall[] = injectionOutcomes.map(({ endpoint, role, status, body }) => ({
      method: 'POST', path: `/rpc/${endpoint}`, role, status, response: body, kind: 'injection',
    }));
    expect(checkCompleteAppApiMatrix(parsed.manifest, [...calls, ...injectionCalls]).ok).toBe(true);
    expect(checkCompleteAppApiMatrix(parsed.manifest, [...calls, { ...injectionCalls[0]!, status: 200 }]).ok).toBe(false);
    expect(injectionOutcomes).toEqual([
      { endpoint: 'lookup', role: 'owner', status: 400, body: { error: 'invalid-rpc-request' } },
      { endpoint: 'lookup', role: 'viewer', status: 400, body: { error: 'invalid-rpc-request' } },
      { endpoint: 'lookup', role: 'anon', status: 401, body: { error: 'unauthorized' } },
      { endpoint: 'privateLookup', role: 'owner', status: 400, body: { error: 'invalid-rpc-request' } },
      { endpoint: 'privateLookup', role: 'viewer', status: 403, body: { error: 'forbidden' } },
      { endpoint: 'privateLookup', role: 'anon', status: 401, body: { error: 'unauthorized' } },
    ]);
    const after = await send('/__rpc/lookup', owner);
    expect(await after.json()).toEqual({ rows: [] });
    const canonical = await send('/rpc/lookup', owner);
    expect(canonical.status).toBe(200);
    expect(await canonical.json()).toEqual({ rows: [] });
    expect((await send('/rpc/privateLookup', viewer)).status).toBe(403);
    expect((await send('/rpc/lookup', undefined)).status).toBe(401);

    let published = 0;
    const deploy = (broken: boolean) => createAppSiteDeployRoute({
      resolveOwner: async () => ({ memberId: 'owner-1', userSlug: 'test-user', plan: 'free', entitlements: {} }),
      createFromTemplate: async () => ({ appRoot: appDir }),
      build: async () => ({ appRoot: join(appDir, 'out'), verifyText: 'contract fixture' }),
      verifyRealHostContract: async ({ source, build }) => {
        if (source.appRoot !== appDir || build.appRoot !== join(appDir, 'out')) return false;
        const realCalls: RecordedAppApiCall[] = [];
        const injectionStatuses: number[] = [];
        for (const name of ['lookup', 'privateLookup']) {
          for (const [role, cookie] of [['owner', owner], ['viewer', viewer], ['anon', undefined], ['__undeclared_role__', '__Host-app-session=invalid']] as const) {
            const response = await send(`/rpc/${broken && name === 'lookup' ? 'missing' : name}`, cookie);
            realCalls.push({ method: 'POST', path: `/rpc/${name}`, role, status: response.status, response: await response.json() });
          }
          for (const cookie of [owner, viewer, undefined]) injectionStatuses.push((await send(`/rpc/${name}`, cookie, '1 OR 1=1')).status);
        }
        return checkCompleteAppApiMatrix(parsed.manifest, realCalls).ok
          && JSON.stringify(injectionStatuses) === JSON.stringify([400, 400, 401, 400, 403, 401]);
      },
      publish: async () => { published += 1; },
      verify: async () => ({ status: 200, body: 'contract fixture' }),
    });
    const request = () => new Request('https://api.elanous.ai/v1/apps/sim-contract/deploy', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ templateId: 'fixture' }),
    });
    expect((await deploy(false)(request()))?.status).toBe(200);
    expect(published).toBe(1);
    expect((await deploy(true)(request()))?.status).toBe(403);
    expect(published).toBe(1);
  } finally {
    loaded.appHost.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('SIM-APPDB role matrix records real world allow and deny results', () => {
  const parsed = parseAppManifest(simRpcManifest);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const world = createFakeAppDbWorld([parsed.manifest]);
  try {
    const calls: RecordedAppApiCall[] = [];
    for (const name of ['lookup', 'privateLookup']) {
      for (const role of ['owner', 'viewer', 'anon', '__undeclared_role__']) {
        try {
          const rows = world.rpc('sim-contract', name, { id: 1 }, role);
          calls.push({ method: 'POST', path: `/rpc/${name}`, role, status: 200, response: { rows } });
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'app role is not allowed') throw error;
          calls.push({ method: 'POST', path: `/rpc/${name}`, role, status: 403, response: { error: 'forbidden' } });
        }
      }
    }
    expect(calls.map(({ status }) => status)).toEqual([200, 200, 403, 403, 200, 403, 403, 403]);
    expect(checkCompleteAppApiMatrix(parsed.manifest, calls).ok).toBe(true);
    expect(checkCompleteAppApiMatrix(parsed.manifest, calls.slice(0, -1)).ok).toBe(false);
    expect(checkRecordedAppApiCalls(parsed.manifest, calls)).toEqual({
      world: 'simulation', ok: true, checkedCalls: 8, mismatches: [], rerun: { callIndexes: [] },
    });
    const malformed = { ...calls[0]!, response: { rows: 'not-an-array' } };
    expect(checkRecordedAppApiCalls(parsed.manifest, [malformed]).mismatches).toEqual([
      { path: '/calls/0/response/rows', reason: 'response-type' },
    ]);
  } finally { world.close(); }
});

test('SIM-APPDB rejects an injection string in an integer parameter without changing data', () => {
  const parsed = parseAppManifest(simRpcManifest);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const world = createFakeAppDbWorld([parsed.manifest]);
  try {
    expect(() => world.rpc('sim-contract', 'lookup', { id: '1 OR 1=1' }, 'owner')).toThrow();
    expect(world.rpc('sim-contract', 'lookup', { id: 1 }, 'owner')).toEqual([]);
    expect(world.changes()).toEqual([]);
  } finally { world.close(); }
});

function implementationContract() {
  const parsed = parseAppManifest(manifest);
  if (!parsed.ok) throw new Error('fixture must parse');
  return parsed.manifest;
}

const validSummary: RecordedAppApiCall = {
  method: 'POST', path: '/actions/summarize', role: 'owner', status: 200,
  response: { ok: true, text: 'fixture summary' },
};

test('fake app host version drift produces a location and successful independent rerun receipt', () => {
  const host = createFakeAppHost([{ slug: 'role-matrix', current: 'broken', versions: [
    { id: 'broken', files: { '/actions/summarize': JSON.stringify({ ok: true, text: 42 }) } },
    { id: 'fixed', files: { '/actions/summarize': JSON.stringify(validSummary.response) } },
  ] }]);
  const capture = (): RecordedAppApiCall => {
    const response = host.fetch('role-matrix.app.sim.invalid', validSummary.path);
    return { ...validSummary, status: response.status, response: JSON.parse(response.body) };
  };
  const first = checkRecordedAppApiCalls(implementationContract(), [capture()]);
  expect(first).toEqual({ world: 'simulation', ok: false, checkedCalls: 1,
    mismatches: [{ path: '/calls/0/response/@field:0', reason: 'response-type' }],
    rerun: { callIndexes: [0] } });
  host.deploy('role-matrix', 'fixed');
  const second = checkRecordedAppApiCalls(implementationContract(), first.rerun.callIndexes.map(() => capture()));
  expect(second).toEqual({ world: 'simulation', ok: true, checkedCalls: 1, mismatches: [], rerun: { callIndexes: [] } });
  expect(first.ok).toBe(false);
});

test('recorded route, method, role leak, missing fields and RPC envelope mismatches retain call ordinals', () => {
  const calls: RecordedAppApiCall[] = [
    { ...validSummary, path: '/actions/not-declared?secret=sim-only' },
    { ...validSummary, method: 'GET' },
    { ...validSummary, role: '__injected_role__' },
    { ...validSummary, response: { ok: true } },
    { ...validSummary, response: [] },
    { method: 'POST', path: '/rpc/listNotes', role: 'owner', status: 200, response: { rows: 'wrong' } },
  ];
  const result = checkRecordedAppApiCalls(implementationContract(), calls);
  expect(result.mismatches).toEqual([
    { path: '/calls/0/path', reason: 'route' },
    { path: '/calls/1/method', reason: 'method' },
    { path: '/calls/2/status', reason: 'status' },
    { path: '/calls/3/response/@field:0', reason: 'missing-field' },
    { path: '/calls/4/response', reason: 'response-type' },
    { path: '/calls/5/response/rows', reason: 'response-type' },
  ]);
  expect(result.rerun.callIndexes).toEqual([0, 1, 2, 3, 4, 5]);
  expect(JSON.stringify(result)).not.toContain('sim-only');
  expect(checkRecordedAppApiCalls(implementationContract(), calls)).toEqual(result);
});

test('allowed, anonymous public, and denied captured calls match the implementation role matrix', () => {
  expect(checkRecordedAppApiCalls(implementationContract(), [
    validSummary,
    { ...validSummary, role: 'viewer', status: 403, response: { error: 'forbidden' } },
    { ...validSummary, role: 'injected', status: 403, response: { error: 'forbidden' } },
    { method: 'POST', path: '/rpc/publicStatus', role: 'anon', status: 200, response: { rows: [] } },
  ]).ok).toBe(true);
});

test('async action receipts check the accepted job envelope and deduplicate replay indexes', () => {
  const contract = { ...implementationContract(), actions: {
    render: { builtin: 'generate', async: true, spend: 'confirmed', input: {}, output: {} },
  } };
  const accepted = { ...validSummary, path: '/actions/render', status: 202, response: { ok: true, jobId: 'fake-job' } };
  expect(checkRecordedAppApiCalls(contract, [accepted]).ok).toBe(true);
  const bad = checkRecordedAppApiCalls(contract, [{ ...accepted, response: {} }]);
  expect(bad.mismatches).toHaveLength(2);
  expect(bad.rerun.callIndexes).toEqual([0]);
  expect(checkRecordedAppApiCalls(contract, [{ ...accepted, status: 200 }]).mismatches[0]?.reason).toBe('status');
});


test('empty capture cannot pass and a changed output contract invalidates an old response', () => {
  expect(checkRecordedAppApiCalls(implementationContract(), []).ok).toBe(false);
  const changed = { ...implementationContract(), actions: { summarize: {
    builtin: 'summarize', input: { text: 'text' }, output: { text: 'text', revision: 'int' },
  } } };
  expect(checkRecordedAppApiCalls(changed, [validSummary]).mismatches).toEqual([
    { path: '/calls/0/response/@field:1', reason: 'missing-field' },
  ]);
  expect(checkRecordedAppApiCalls(changed, [{ ...validSummary, response: { ok: true, text: 'summary', revision: 1.5 } }]).ok).toBe(false);
  expect(checkRecordedAppApiCalls(changed, [{ ...validSummary, response: { ok: true, text: 'summary', revision: 2 } }]).ok).toBe(true);
});

test('version compatibility rejects making a required response field optional', () => {
  const previous = { ...implementationContract(), actions: { summarize: {
    builtin: 'summarize', output: { text: { type: 'text' } },
  } } };
  const current = { ...implementationContract(), actions: { summarize: {
    builtin: 'summarize', output: { text: { type: 'text', default: 'summary' } },
  } } };
  expect(compareAppApiVersions(previous, current)).toEqual([
    { path: '/actions/@entry:0/output/@field:0', reason: 'field-optional' },
  ]);
  expect(compareAppApiVersions(current, previous)).toEqual([]);
});

test('action execution mode changes break the response contract in either direction', () => {
  const sync = { ...implementationContract(), actions: { summarize: { output: { text: 'text' } } } };
  const asyncContract = { ...implementationContract(), actions: { summarize: { output: { text: 'text' }, async: true } } };
  const explicitSync = { ...implementationContract(), actions: { summarize: { output: { text: 'text' }, async: false } } };
  const expected = [{ path: '/actions/@entry:0/async', reason: 'execution-mode-changed' }];
  expect(checkRecordedAppApiCalls(asyncContract, [validSummary], sync).mismatches).toContainEqual(expected[0]);
  expect(checkRecordedAppApiCalls(sync, [validSummary], asyncContract).mismatches).toContainEqual(expected[0]);
  expect(checkRecordedAppApiCalls(explicitSync, [validSummary], sync).ok).toBe(true);
  expect(checkRecordedAppApiCalls(sync, [validSummary], explicitSync).ok).toBe(true);
});

test('injection rejection is checked separately and cannot satisfy the ordinary role matrix', () => {
  const contract = implementationContract();
  const attack = { ...validSummary, kind: 'injection' as const };
  expect(checkRecordedAppApiCalls(contract, [{ ...attack, status: 400, response: { error: 'invalid-input' } }]).ok).toBe(true);
  expect(checkRecordedAppApiCalls(contract, [{ ...attack, status: 200 }]).ok).toBe(false);
  expect(checkRecordedAppApiCalls(contract, [{ ...attack, status: 500 }]).ok).toBe(false);
  expect(checkCompleteAppApiMatrix(contract, [{ ...attack, status: 400 }]).missing).toContainEqual({
    method: 'POST', path: '/actions/summarize', role: 'owner', auth: 'declared', expected: 'allow',
  });
});

test('authenticated denied roles accept either authentication or authorization rejection, never success', () => {
  const manifest: AppManifest = {
    apiVersion: 'elanous.app/v0', slug: 'role-matrix', title: 'Role matrix',
    roles: { owner: { via: 'nexus-session' }, viewer: { via: 'app-session' } },
    actions: { summarize: { builtin: 'summarize', allow: ['owner'] } },
  };
  for (const [status, pass] of [[401, true], [403, true], [200, false]] as const) {
    const result = checkRecordedAppApiCalls(manifest, [
      { method: 'POST', path: '/actions/summarize', role: 'viewer', status, response: {} },
    ]);
    expect(result.ok).toBe(pass);
  }
});

test('recorder captures the real action route only for its configured app', async () => {
  const recorder = createAppApiCallRecorder('role-matrix');
  const handler = recorder.capture(request => handleAppActionRequest(request, {
    authorize: () => true,
    getDeclaration: () => ({ builtin: 'summarize', uses: [] }),
    run: async () => ({ text: 'summary' }),
  }), 'owner');
  for (const slug of ['role-matrix', 'other-app']) {
    const response = await handler(new Request(`http://nexus.invalid/v1/apps/${slug}/actions/summarize`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hello' }),
    }));
    expect(response?.status).toBe(200);
  }
  expect(recorder.calls()).toEqual([{ method: 'POST', path: '/actions/summarize', role: 'owner', status: 200, response: { ok: true, text: 'summary' } }]);
});

test('APP-API-CONTRACT-CHECK-WIRE: recorder captures handler exchanges and checks them against manifest', async () => {
  const manifest = implementationContract();
  const recorder = createAppApiCallRecorder();
  let brokenOutput = false;
  const fakeHostHandler = async (req: Request): Promise<Response> => {
    const pathname = new URL(req.url).pathname;
    if (pathname === '/rpc/listNotes') {
      return Response.json({ rows: [{ id: 1 }] }, { status: 200 });
    }
    if (pathname === '/actions/summarize') {
      return Response.json(brokenOutput ? { ok: true } : { ok: true, text: 'done' }, { status: 200 });
    }
    if (pathname === '/index.html') {
      return new Response('<html>ok</html>', { status: 200 });
    }
    return Response.json({ error: 'denied' }, { status: 403 });
  };

  const callAsOwner = recorder.capture(fakeHostHandler, 'owner');
  const callAsAnon = recorder.capture(fakeHostHandler, 'anon');

  // Non-API static requests are ignored by the contract recorder; RPC/action calls are captured.
  const staticRes = await callAsAnon(new Request('http://demo.app.localhost/index.html'));
  expect(await staticRes.text()).toContain('<html>ok</html>');

  const rpcRes = await callAsOwner(new Request('http://demo.app.localhost/rpc/listNotes', { method: 'POST' }));
  expect(await rpcRes.json()).toEqual({ rows: [{ id: 1 }] });

  await callAsOwner(new Request('http://demo.app.localhost/actions/summarize', { method: 'POST' }));
  expect(recorder.calls()).toHaveLength(2);
  expect(recorder.check(manifest).ok).toBe(true);

  // Drifted action output is detected in the same execution with exact rerun index.
  brokenOutput = true;
  await callAsOwner(new Request('http://demo.app.localhost/actions/summarize', { method: 'POST' }));
  const drifted = recorder.check(manifest);
  expect(drifted.ok).toBe(false);
  expect(drifted.mismatches).toEqual([{ path: '/calls/2/response/@field:0', reason: 'missing-field' }]);
  expect(drifted.rerun.callIndexes).toEqual([2]);
});

test('verifyBuiltAppRealHostContract validates static and API-backed apps and rejects missing or mismatched manifests', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-site-deploy-real-host-'));
  const appsRoot = join(root, 'apps');
  const staticRoot = join(appsRoot, 'static-app');
  const rpcRoot = join(appsRoot, 'rpc-app');
  mkdirSync(join(staticRoot, 'out'), { recursive: true });
  mkdirSync(join(rpcRoot, 'out'), { recursive: true });
  writeFileSync(join(staticRoot, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: static-app\ntitle: Static App\nfrontend:\n  kind: static-export\n  out: out\nroles:\n  public: { via: public-read }\n');
  writeFileSync(join(staticRoot, 'out', 'index.html'), '<html><body>static</body></html>');
  writeFileSync(join(rpcRoot, 'app.yaml'), [
    'apiVersion: elanous.app/v0',
    'slug: rpc-app',
    'title: RPC App',
    'frontend:',
    '  kind: static-export',
    '  out: out',
    'tables:',
    '  notes:',
    '    columns:',
    '      id: { type: int, primary: true }',
    'roles:',
    '  owner: { via: nexus-session }',
    'rpc:',
    '  listNotes:',
    '    sql: SELECT id FROM notes',
    '    allow: [owner]',
  ].join('\n'));
  writeFileSync(join(rpcRoot, 'out', 'index.html'), '<html><body>rpc</body></html>');
  const owner = { memberId: 'member-11', userSlug: 'seoul-dev', plan: 'free', entitlements: {} };
  try {
    expect(await verifyBuiltAppRealHostContract({ appSlug: 'static-app', source: { appRoot: staticRoot, appSlug: 'static-app' }, owner })).toBe(true);
    expect(await verifyBuiltAppRealHostContract({ appSlug: 'other-slug', source: { appRoot: staticRoot, appSlug: 'static-app' }, owner })).toBe(false);
    expect(await verifyBuiltAppRealHostContract({ appSlug: 'missing-app', source: { appRoot: join(appsRoot, 'missing-app') }, owner })).toBe(false);
    expect(await verifyBuiltAppRealHostContract({ appSlug: 'rpc-app', source: { appRoot: rpcRoot, appSlug: 'rpc-app' }, owner, publicUserSlug: 'seoul-dev' })).toBe(true);
    rmSync(join(rpcRoot, 'out'), { recursive: true, force: true });
    expect(await verifyBuiltAppRealHostContract({ appSlug: 'rpc-app', source: { appRoot: rpcRoot, appSlug: 'rpc-app' }, owner, publicUserSlug: 'seoul-dev' })).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
