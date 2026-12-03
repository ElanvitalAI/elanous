// ACP-PARITY-WARM-POOL — the ACP brain pool warms a worker ahead of the first call and reaps
// exactly the processes it spawned (SIGTERM via the child handle, SIGKILL on its own pid after the grace).
import { describe, expect, test } from 'bun:test';
import { ACP_LLM_BACKENDS } from '../src/llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy, reapAcpLlmPoolsSync, type PoolAgent } from '../src/llm/acp-llm/pool.js';
import { prewarmAcpBrain } from '../src/llm/acp-llm/route.js';

const GB = 1024 ** 3;

interface FakeChild {
  pid: number;
  stops: number;
  exit: () => void;
}

/** A fake agent per spawn. `ignoreTerm`: stop() does not make the process exit (a child that ignores SIGTERM). */
function fakeSpawner(opts: { ignoreTerm?: boolean; startFails?: boolean; startGate?: Promise<void> } = {}) {
  const children: FakeChild[] = [];
  let nextPid = 4100;
  const createAgent = (): PoolAgent => {
    let running = false;
    let exited: () => void = () => {};
    const exitP = new Promise<void>((r) => { exited = r; });
    const child: FakeChild = { pid: nextPid++, stops: 0, exit: () => { running = false; exited(); } };
    children.push(child);
    const agent = {
      get alive() { return running; },
      get pid() { return running ? child.pid : null; },
      async start() {
        if (opts.startGate) await opts.startGate;
        if (opts.startFails) throw new Error('spawn agy ENOENT');
        running = true;
      },
      async stop() {
        child.stops++;
        if (!opts.ignoreTerm) child.exit();
      },
      whenExited: () => (running ? exitP : Promise.resolve()),
      newSession: async () => 'sess-1',
      closeSession: async () => true,
    };
    return agent as unknown as PoolAgent;
  };
  return { children, createAgent };
}

function pool(spawner: ReturnType<typeof fakeSpawner>, kills: Array<[number, string]> = []) {
  return new AcpLlmPool(
    { ...ACP_LLM_BACKENDS.agy, spec: async () => ({ id: 'agy', command: 'agy', args: ['acp'] }) as never },
    {
      policy: { ...defaultPoolPolicy(16 * GB), stopGraceMs: 30 },
      createAgent: spawner.createAgent,
      readRssMb: async () => 100,
      cwd: '/tmp',
      env: {},
      kill: (pid, signal) => { kills.push([pid, signal]); },
    },
  );
}

describe('ACP-PARITY-WARM-POOL', () => {
  test('warm() starts one idle worker; a second warm() does not start another', async () => {
    const s = fakeSpawner();
    const p = pool(s);
    expect(await p.warm()).toBe(true);
    expect(await p.warm()).toBe(true);
    expect(s.children.length).toBe(1);
    expect(p.stats().workers).toBe(1);
    expect(p.stats().busy).toBe(0);
    expect(p.stats().pids).toEqual([4100]);
    // The first real call takes the warm process.
    const lease = await p.lease();
    expect(lease.warmProcess).toBe(true);
    lease.release({ healthy: true });
    await p.dispose();
  });

  test('a failed warm-up resolves false, leaves no worker, and the next lease spawns again', async () => {
    const s = fakeSpawner({ startFails: true });
    const p = pool(s);
    expect(await p.warm()).toBe(false);
    expect(p.stats().workers).toBe(0);
    await expect(p.lease()).rejects.toBeDefined();
    expect(s.children.length).toBe(2);
    await p.dispose();
  });

  test('dispose stops every spawned child and leaves no pid behind', async () => {
    const s = fakeSpawner();
    const kills: Array<[number, string]> = [];
    const p = pool(s, kills);
    await p.warm();
    await p.dispose();
    expect(s.children.map((c) => c.stops)).toEqual([1]);
    expect(kills).toEqual([]);
    expect(p.stats().pids).toEqual([]);
  });

  test('a child that ignores SIGTERM gets SIGKILL on its own pid after the grace', async () => {
    const s = fakeSpawner({ ignoreTerm: true });
    const kills: Array<[number, string]> = [];
    const p = pool(s, kills);
    await p.warm();
    await p.dispose();
    expect(kills).toEqual([[4100, 'SIGKILL']]);
  });

  test('double dispose is a no-op the second time', async () => {
    const s = fakeSpawner();
    const kills: Array<[number, string]> = [];
    const p = pool(s, kills);
    await p.warm();
    await p.dispose();
    await p.dispose();
    expect(s.children[0]!.stops).toBe(1);
    expect(kills).toEqual([]);
  });

  test('dispose during a warm-up stops the process that comes up after it', async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((r) => { open = r; });
    const s = fakeSpawner({ startGate: gate });
    const p = pool(s);
    const warming = p.warm();
    await new Promise((r) => setTimeout(r, 5));
    const disposing = p.dispose();
    open();
    expect(await warming).toBe(false);
    await disposing;
    await new Promise((r) => setTimeout(r, 5));
    expect(s.children.length).toBe(1);
    // Stopped once by dispose (mid-handshake), once more when the handshake finished after dispose.
    expect(s.children[0]!.stops).toBe(2);
    expect(p.stats().workers).toBe(0);
    // A disposed pool starts nothing new.
    expect(await p.warm()).toBe(false);
    expect(s.children.length).toBe(1);
  });

  test('the exit-hook path SIGTERMs every live worker synchronously', async () => {
    const s = fakeSpawner();
    const p = pool(s);
    await p.warm();
    expect(reapAcpLlmPoolsSync()).toBe(1);
    expect(s.children[0]!.stops).toBe(1);
    expect(p.stats().workers).toBe(0);
    await p.dispose();
  });

  test('prewarmAcpBrain only answers for ACP model refs', () => {
    expect(prewarmAcpBrain('gpt-6.1-terra')).toBe(false);
    expect(prewarmAcpBrain(undefined)).toBe(false);
  });
});
