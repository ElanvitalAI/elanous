import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { admitDrDecision } from '../../../hq/dr-failover.js';
import { drFailoverDoorMain, type DoorPorts } from '../../../hq/dr-failover-door.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DR-FAILOVER-DOOR',
  title: 'Dream failover requires a down HQ and explicit approval',
  async run(ctx) {
    const home = ctx.universeRoot;
    const cfg = join(home, '.elanous-hqcfg');
    const dr = join(home, '.elanous-hq/dr');
    const decisions = join(dr, 'decisions');
    mkdirSync(cfg, { recursive: true });
    mkdirSync(decisions, { recursive: true });
    writeFileSync(join(cfg, 'config.json'), JSON.stringify({ hq: { hostName: 'dream', standby: 'backup' } }));
    let now = Date.parse('2026-12-16T05:40:00+09:00') / 1000;
    const lease = (age: number) => writeFileSync(join(home, '.elanous-hq/lease.json'),
      JSON.stringify({ holder: 'office', generation: 16, renewedAt: now - age }));
    let ping = true;
    let nexus = false;
    let vm = 'TERMINATED';
    let calls = 0;
    let starts = 0;
    const messages: string[] = [];
    const reads: string[] = [];
    const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });
    const ports: DoorPorts = {
      home, env: {}, now: () => now,
      readText(path) { reads.push(path); return readFileSync(path, 'utf8'); },
      async send(text) { messages.push(text); return { sent: true }; },
      run(cmd, args, env) {
        calls++;
        if (cmd === 'tailscale' && args[0] === 'status') return ok('{"BackendState":"Running","MagicDNSSuffix":"tn.example"}');
        if (cmd === 'tailscale' && args[0] === 'ping') return ping ? ok('pong from office')
          : { status: 1, stdout: '', stderr: 'ping "office" timed out' };
        if (cmd === 'curl') return nexus ? ok('200') : { status: 28, stdout: '000', stderr: '' };
        if (cmd === 'python3' && args[1] === 'card') return ok('{"ok":true,"messageId":7}');
        if (cmd === 'gcloud' && args[2] === 'describe') return ok(vm);
        if (cmd === 'gcloud' && args[2] === 'start') {
          assert.deepEqual(args.slice(0, 4), ['compute', 'instances', 'start', 'hq-cloud']);
          assert.equal(env?.CLOUDSDK_CONFIG, join(home, '.config/elanous-dr/gcloud'));
          starts++;
          return ok('');
        }
        throw new Error('Unexpected device call: ' + cmd);
      },
    };
    async function invoke(rc: number, ...argv: string[]) {
      const lines: string[] = [];
      const actual = await drFailoverDoorMain([...argv, '--config-dir', cfg], ports, line => lines.push(line));
      ctx.recorder.event('hq-failover', { argv, rc: actual, starts, decisions: readdirSync(decisions).length });
      assert.equal(actual, rc, lines.join('\n'));
      return lines.join('\n');
    }
    lease(60);
    await invoke(3, 'start', '--apply');
    assert.equal(calls, 0);
    assert.equal(reads.length, 1);
    assert.match(reads[0]!, /hq-dr-failover-door\.yaml$/);
    assert.deepEqual(readdirSync(dr), ['decisions']);
    assert.match(await invoke(3, 'start'), /door is CLOSED/);
    ports.env.DR_FAILOVER_CONFIRM = 'TRANSFER';
    const blocked = async (guard: string) => {
      assert.ok((await invoke(3, 'start', '--apply')).includes('STOP ' + guard));
      assert.equal(starts, 0);
      assert.deepEqual(readdirSync(decisions), []);
    };
    ping = false;
    await blocked('hq-down');
    lease(3600);
    ping = true;
    await blocked('hq-down');
    ping = false;
    nexus = true;
    await blocked('hq-down');
    nexus = false;
    writeFileSync(join(dr, 'hold'), 'hold');
    await blocked('no-hold');
    unlinkSync(join(dr, 'hold'));
    vm = 'RUNNING';
    await blocked('vm-stopped');
    vm = 'TERMINATED';
    assert.match(await invoke(0, 'start'), /door is OPEN/);
    assert.equal(starts, 0);
    assert.deepEqual(readdirSync(decisions), []);

    const latest = () => JSON.parse(readFileSync(join(decisions, readdirSync(decisions).sort().at(-1)!), 'utf8'));
    await invoke(0, 'start', '--apply');
    assert.equal(starts, 1);
    const decision = latest();
    assert.equal(decision.scenario, 'B_CLOUD');
    assert.equal(decision.approval.card_id, 'cli:dream');
    assert.equal(decision.fence.demote, 'office');
    assert.equal(decision.fence.lease_generation, 16);
    assert.equal(admitDrDecision(decision, { self: 'hq-cloud', nowMs: now * 1000, apply: true }).ok, true);
    for (const file of ['failover-door.jsonl', 'ledger.jsonl']) {
      assert.match(readFileSync(join(dr, file), 'utf8'), /"action":"started"/);
    }
    assert.match(messages.join('\n'), /Cloud HQ move started/);
    now++;
    await invoke(0, 'start', '--apply');
    assert.equal(readdirSync(decisions).length, 1);
    assert.equal(starts, 2);
    ports.env = {};
    now++;
    await invoke(0, 'request', '--reason', 'check cancellation');
    await invoke(0, 'cancel', '--reason', 'office restored');
    assert.equal(latest().scenario, 'NONE');
    assert.ok(!readdirSync(dr).includes('failover-request.json'));
    assert.equal(starts, 2);

    for (const answer of ['no', 'yes', 'timeout']) {
      now++;
      await invoke(0, 'request', '--reason', 'office outage');
      const { id } = JSON.parse(readFileSync(join(dr, 'failover-request.json'), 'utf8'));
      if (answer === 'timeout') now += 1800;
      else writeFileSync(join(dr, 'crown-answers.jsonl'), JSON.stringify({
        event: 'crown-answer', id, answer, at: '2026-12-16 05:40:0' + (answer === 'no' ? '3' : '4') + ' KST',
      }) + '\n');
      const result = await invoke(0, 'tick');
      if (answer === 'yes') {
        assert.equal(latest().approval.card_id, 'tg-dr:' + id);
        assert.equal(latest().scenario, 'B_CLOUD');
        await invoke(0, 'tick');
      } else assert.match(result, answer === 'no' ? /declined/ : /expired/);
      assert.equal(starts, answer === 'no' ? 2 : 3);
    }
    return { ok: true };
  },
}];
