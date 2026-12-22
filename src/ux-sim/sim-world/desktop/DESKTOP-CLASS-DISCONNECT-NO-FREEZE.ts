// DESKTOP-CLASS-DISCONNECT-NO-FREEZE — a Windows device whose access tools never answer. Real parts: applyClassLlm, undoClassLlm and the
// default owner-only step, with a real child process standing in for whoami. 🔗 내부 문서 `COMPUTE-GRANT` §9c
import { deepStrictEqual, ok } from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connectPractice, disconnectPractice, restoreEndedPractices, type PracticeDeps } from '../../../../apps/desktop/src/credit-redeem/codex-practice.js';
import { applyClassLlm, codexConfigPath, codexEnvPath, eraseClassKey, undoClassLlm, type ClassLlmSetup } from '../../../kit/compute-grant/codex-setup.js';
import { ownerOnlyAsync } from '../../../kit/compute-grant/owner-only.js';
import type { SimWorldScenario } from '../types.js';

const KEY = 'sk-class-fixture-key';
const setup: ClassLlmSetup = { provider: 'fixture', providerId: 'fixture', envKey: 'CLASS_TEST', profile: 'class', model: 'class-model',
  apiBase: 'https://relay.example.test/v1', wireApi: 'responses', key: KEY };

/** Run `body` with a `whoami` first on PATH that never answers. */
async function withHungTools<T>(root: string, body: () => Promise<T>): Promise<T> {
  const bin = join(root, 'hung-bin'), path = process.env.PATH;
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'whoami'), '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
  process.env.PATH = `${bin}:${path}`;
  try { return await body(); } finally { process.env.PATH = path; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-CLASS-DISCONNECT-NO-FREEZE',
  title: 'Disconnect takes the class key out while the Windows access tools hang, and a hung setup never stops the app',
  async run({ universeRoot }) {
    const home = join(universeRoot, 'student');
    const windows = { home, platform: 'win32' as const, env: {} };
    const config = codexConfigPath(home), env = codexEnvPath(home);
    mkdirSync(join(home, '.codex'), { recursive: true });
    writeFileSync(config, 'model = "their-model"\n');
    writeFileSync(env, 'MY_OWN_VAR=1\n');
    ok((await applyClassLlm(setup, { ...windows, protect: () => {} })).ok);
    ok(readFileSync(env, 'utf8').includes(KEY));
    await withHungTools(universeRoot, async () => {
      const began = performance.now();
      const undo = await undoClassLlm(setup.envKey, windows);
      deepStrictEqual([undo.envCleared, undo.configChanged], [true, true]);
      ok(performance.now() - began < 5_000, 'disconnect waited for the access tool');
      deepStrictEqual([readFileSync(config, 'utf8'), readFileSync(env, 'utf8')], ['model = "their-model"\n', 'MY_OWN_VAR=1\n']);
      // The setup needs the tool. It fails after its limit, writes nothing, and the app's own timers keep running meanwhile.
      let beats = 0;
      let beat = setTimeout(function tick() { beats++; beat = setTimeout(tick, 20); }, 20);
      const again = await applyClassLlm(setup, { ...windows, protect: ownerOnlyAsync('win32', 600) });
      clearTimeout(beat);
      ok(!again.ok && /did not answer/u.test(again.detail ?? '') && !again.detail!.includes(KEY));
      ok(beats >= 5, `the app was stopped: ${beats} beats`);
      // Both tools slow: the limit is one for the two, not one each.
      const slowTools = ((_file: string, _args: string[], _o: unknown, done: (e: null, out: string) => void) => {
        const answer = setTimeout(() => done(null, '"pc\\\\student","S-1-5-21-1-2-3-1001"'), 400);
        return { kill: () => clearTimeout(answer) };
      }) as unknown as NonNullable<Parameters<typeof ownerOnlyAsync>[2]>;
      const from = performance.now();
      ok(!(await applyClassLlm(setup, { ...windows, protect: ownerOnlyAsync('win32', 600, slowTools) })).ok);
      ok(performance.now() - from < 750, `${performance.now() - from} ms for one limit of 600`);
    });
    deepStrictEqual([readFileSync(config, 'utf8'), readFileSync(env, 'utf8')], ['model = "their-model"\n', 'MY_OWN_VAR=1\n']);
    deepStrictEqual(readdirSync(join(home, '.codex')).filter(f => f.includes('eln-tmp')), []);
    // Two setups and a disconnect pressed on top of each other, with the person's own edit arriving during the wait.
    const slow = { ...windows, protect: () => new Promise<void>(done => setTimeout(done, 60)) };
    const first = applyClassLlm(setup, slow, 'code-a'), second = applyClassLlm({ ...setup, key: `${KEY}-2` }, slow, 'code-b');
    writeFileSync(env, 'MY_OWN_VAR=2\n');
    const both = await Promise.all([first, second]);
    deepStrictEqual(both.map(r => r.ok), [true, true]);
    ok(readFileSync(env, 'utf8').startsWith('MY_OWN_VAR=2\n') && readFileSync(env, 'utf8').includes(`${KEY}-2`));
    deepStrictEqual(readFileSync(env, 'utf8').match(/CLASS_TEST=/gu)?.length, 1);
    const third = applyClassLlm({ ...setup, key: `${KEY}-3` }, slow, 'code-b'), pressed = undoClassLlm(setup.envKey, slow, 'code-b');
    deepStrictEqual([(await third).ok, (await pressed).envCleared], [true, true]);
    deepStrictEqual([readFileSync(config, 'utf8'), readFileSync(env, 'utf8')], ['model = "their-model"\n', 'MY_OWN_VAR=2\n']);
    deepStrictEqual(readdirSync(join(home, '.codex')).filter(f => f.includes('eln-tmp')), []);
    return { ok: true };
  },
}, {
  id: 'DESKTOP-CLASS-DISCONNECT-RESUMED',
  title: 'A disconnect cut off half way is finished at the next start: its seat goes back while another class keeps the shared parts',
  async run({ universeRoot }) {
    const codex = { home: join(universeRoot, 'student'), platform: 'win32' as const, env: {}, protect: () => {} };
    mkdirSync(join(codex.home, '.codex'), { recursive: true });
    const until = '2027-01-04T14:59:59.000Z', seatsPath = join(universeRoot, 'seats.json'), released: string[] = [];
    const seat = (name: string) => ({ relay: 'https://relay.example.test', grant: `g_${name}`, seat: `seat_${name}`, token: KEY, from: 'Class', jobs: ['llm-key'],
      until, redeemedAt: '2027-01-04T01:00:00.000Z', code: `CODE-${name}`, bundle: true, benefit: { kind: 'provider-credential', name: 'Class', until },
      llm: { provider: setup.provider, envKey: setup.envKey, profile: setup.profile, providerId: setup.providerId, model: setup.model, expiresAt: until } });
    const deps: PracticeDeps = { codex, seatsPath, release: async s => { released.push(s.seat); return { ok: true }; },
      mcp: { connect: async () => ({ ok: true }), disconnect: async () => {}, registered: async () => true } };
    const write = (...names: string[]) => writeFileSync(seatsPath, JSON.stringify({ seats: names.map(seat), pending: [] }));
    write('first');
    ok((await applyClassLlm(setup, codex, 'g_first')).ok && (await connectPractice('CODE-first', deps)).ok);
    // The app stops inside the 3D step: this disconnect never comes back.
    void disconnectPractice('CODE-first', { ...deps, mcp: { ...deps.mcp, disconnect: () => new Promise<void>(() => {}) } });
    await new Promise(done => setTimeout(done, 20));
    ok(!readFileSync(codexEnvPath(codex.home), 'utf8').includes(KEY), 'the class key outlived the first step');
    deepStrictEqual(released, []);
    write('first', 'second');
    ok((await applyClassLlm(setup, codex, 'g_second')).ok && (await connectPractice('CODE-second', deps)).ok);
    const kept = [readFileSync(codexConfigPath(codex.home), 'utf8'), readFileSync(codexEnvPath(codex.home), 'utf8')];
    const running = (async () => new Response(JSON.stringify({ ok: true }))) as unknown as typeof fetch;
    const rows = await restoreEndedPractices(deps, { fetch: running, now: () => new Date('2027-01-04T02:00:00Z') });
    deepStrictEqual(rows, [{ code: 'CODE-first', ended: 'disconnected', restored: true, incomplete: [] }]);
    deepStrictEqual([released, readFileSync(codexConfigPath(codex.home), 'utf8'), readFileSync(codexEnvPath(codex.home), 'utf8')], [['seat_first'], ...kept]);
    return { ok: true };
  },
}, {
  id: 'DESKTOP-CLASS-DISCONNECT-EVERY-STOP',
  title: 'Wherever the app stops during a disconnect, the next start finishes it: every seat back, no key, no class setup, no mark',
  async run({ universeRoot }) {
    const until = '2027-01-04T14:59:59.000Z', forever = () => new Promise<never>(() => {});
    const base = { relay: 'https://relay.example.test', token: KEY, from: 'Class', until, redeemedAt: '2027-01-04T01:00:00.000Z', code: 'CODE-one', bundle: true };
    const model = { ...base, grant: 'g_model', seat: 'seat_model', jobs: ['llm-key'], benefit: { kind: 'provider-credential', name: 'Class', until },
      llm: { provider: setup.provider, envKey: setup.envKey, profile: setup.profile, providerId: setup.providerId, model: setup.model, expiresAt: until } };
    const seats = [model, { ...base, grant: 'g_3d', seat: 'seat_3d', jobs: ['mesh'] }, { ...base, grant: 'g_voice', seat: 'seat_voice', jobs: ['voice'] }];
    // One run of the app: `stopAt` names the step it never comes back from. The relay's own memory outlives the app.
    const app = (home: string, relay: Set<string>, stopAt?: string) => {
      const seatsPath = join(home, 'seats.json');
      const held = () => (JSON.parse(readFileSync(seatsPath, 'utf8')) as { seats: { seat: string }[] }).seats;
      const mcpFile = join(home, 'mcp-3d'), hang = (step: string) => stopAt === step ? forever() : Promise.resolve();
      const deps: PracticeDeps = { seatsPath, codex: { home, platform: 'darwin' as const, env: {}, protect: () => {} },
        release: async s => {
          await hang(`before ${s.seat}`); relay.delete(s.seat); await hang(`relay took ${s.seat}`);
          writeFileSync(seatsPath, JSON.stringify({ seats: held().filter(x => x.seat !== s.seat), pending: [] })); await hang(`after ${s.seat}`);
          return { ok: true };
        },
        mcp: { connect: async () => { writeFileSync(mcpFile, ''); return { ok: true }; }, registered: async () => existsSync(mcpFile),
          disconnect: async () => { await hang('before the 3D step'); rmSync(mcpFile, { force: true }); await hang('after the 3D step'); } } };
      return { deps, held, mcpFile };
    };
    const mark = (home: string) => join(home, '.codex', '.eln-class-disconnect');
    const stops = ['marked', 'key gone', 'before the 3D step', 'after the 3D step', ...seats.flatMap(s => [`before ${s.seat}`, `relay took ${s.seat}`, `after ${s.seat}`])];
    const left: Record<string, string> = {};
    for (const [n, stop] of stops.entries()) {
      const home = join(universeRoot, `stop-${n}`), relay = new Set(seats.map(s => s.seat)); rmSync(home, { recursive: true, force: true }); mkdirSync(join(home, '.codex'), { recursive: true });
      writeFileSync(codexConfigPath(home), 'model = "their-model"\n'); writeFileSync(codexEnvPath(home), 'MY_OWN_VAR=1\n');
      writeFileSync(join(home, 'seats.json'), JSON.stringify({ seats, pending: [] }));
      const used = app(home, relay);
      ok((await applyClassLlm(setup, used.deps.codex, 'g_model')).ok && (await connectPractice('CODE-one', used.deps)).ok, stop);
      // The two steps with no wait in them are written as the disk they leave behind.
      if (n < 2) { writeFileSync(mark(home), 'g_model\n'); if (n === 1) eraseClassKey(used.deps.codex, 'g_model', setup.envKey); }
      else { let came = false; void disconnectPractice('CODE-one', app(home, relay, stop).deps).then(() => { came = true; }); await new Promise(done => setTimeout(done, 15)); ok(!came, `${stop}: the disconnect was not cut off`); }
      const next = app(home, relay), at = { fetch: (async () => new Response(JSON.stringify({ ok: true }))) as unknown as typeof fetch, now: () => new Date('2027-01-04T02:00:00Z') };
      await restoreEndedPractices(next.deps, at);
      const wrong = [relay.size && `the relay still counts ${[...relay]}`, next.held().length && `seats left ${next.held().map(s => s.seat)}`, existsSync(next.mcpFile) && '3D tool left',
        readFileSync(codexConfigPath(home), 'utf8') !== 'model = "their-model"\n' && 'config not theirs', readFileSync(codexEnvPath(home), 'utf8') !== 'MY_OWN_VAR=1\n' && 'env not theirs',
        existsSync(join(home, '.codex', 'skills')) && 'skill left', existsSync(mark(home)) && 'mark left'].filter(Boolean);
      if (wrong.length) left[stop] = wrong.join(' · ');
    }
    deepStrictEqual(left, {});
    return { ok: true };
  },
}];
