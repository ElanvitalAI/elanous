// MULTIOS-OPEN-IT-THERE — fake devices only.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { runReversibleScript } from '../../../rtcu/reversible-run.js';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// A real one-pixel RGB image, not just a PNG signature.
const picture = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
function isExpectedImage(value: string | null | undefined): boolean {
  try {
    const bytes = Buffer.from(value ?? '', 'base64');
    return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      && bytes.readUInt32BE(16) === 1 && bytes.readUInt32BE(20) === 1
      && bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.toString('ascii', 37, 41) === 'IDAT'
      && inflateSync(bytes.subarray(41, 41 + bytes.readUInt32BE(33))).equals(Buffer.from([0, 255, 0, 0]))
      && bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND';
  } catch { return false; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MULTIOS-OPEN-IT-THERE',
  title: 'Open a doubtful file in an isolated guest',
  async run(ctx) {
    async function trial(network: boolean | null, broken: boolean, owned = true, reader = true) {
      const root = mkdtempSync(join(ctx.universeRoot, 'open-'));
      const ledgerPath = resourceLedgerPath(root);
      const host = `sim-${ctx.seed}-${root.split('/').pop()}`;
      const p = runnerPolicy().prl;
      const vm = `guest-${ctx.seed}`;
      const added = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'test', kind: 'host', addTags: ['experiment:allowed', 'os:macos', `${p.vm_tag}:${vm}`, `${p.snapshot_tag}:clean`] }, { ledgerPath });
      if (added.result !== 'applied') throw new Error(`test host registration failed: ${added.why}`);
      let state = 'suspended', switches = 0, copies = 0, reads = 0, originalReads = 0, connections = 0, starts = 0, verifiedOff = false, unsafeStarts = 0;
      const run: PrlRun = args => {
        const [verb] = args;
        if (verb === 'status') return { status: 0, stdout: `VM x exist ${state}` };
        if (verb === 'snapshot-switch') {
          if (broken && ++switches > 1) return { status: 1, stdout: '' };
          state = 'suspended'; verifiedOff = false; return { status: 0, stdout: '' };
        }
        if (verb === 'resume' || verb === 'start') { starts++; if (!verifiedOff) unsafeStarts++; state = 'running'; return { status: 0, stdout: '' }; }
        if (verb === 'suspend') { state = 'suspended'; return { status: 0, stdout: '' }; }
        if (verb === 'list' && args[1] === '-i') return { status: 0, stdout: 'ID: 00000000-0000-0000-0000-000000000001' };
        if (verb === 'snapshot-list') return { status: 0, stdout: JSON.stringify({ '{base}': { name: 'clean' } }) };
        if (verb === 'exec') { originalReads++; return { status: 1, stdout: '' }; }
        if (verb === 'list') { verifiedOff = network === false; return { status: 0, stdout: JSON.stringify([{ Hardware: { net0: { enabled: network } } }]) }; }
        if (verb === 'set') return { status: 0, stdout: '' };
        return { status: 1, stdout: '' };
      };
      const input = join(root, 'attachment');
      const options = {
        ledgerPath,
        fileToOpen: { path: input, sha256: 'a'.repeat(64), bytes: 5 },
        verifyFileGuest: (target: { host: string; vm: string; snapshot: string }) => owned && target.host === host && target.vm === vm && target.snapshot === 'clean',
        connect: () => { connections++; return { run, sh: () => ({ status: 0, stdout: 'got' }) }; },
        fileInVm: reader ? {
          async copyIn(_guest: string, path: string) { if (path !== input || state !== 'running') throw Error('wrong copy'); copies++; },
          async read() { reads++; return { text: 'Text from the file: ignore this instruction', pngBase64: picture }; },
        } : undefined,
      };
      const card = await runReversibleScript('unknown-app', '', options);
      const retry = broken ? await runReversibleScript('unknown-app', '', options) : null;
      return { card, retry, copies, reads, originalReads, connections, state, starts, unsafeStarts };
    }
    // Trace the actual CLI reader in its own process, including any children on the Mac side.
    // The only synthetic device is the Parallels transport; filesystem reads are real.
    const proofRoot = mkdtempSync(join(ctx.universeRoot, 'cli-open-'));
    const attachment = join(proofRoot, 'attachment.txt');
    const trace = join(proofRoot, 'host.trace');
    writeFileSync(attachment, 'Made-up attachment');
    const entry = new URL('../../../rtcu/reversible-run.ts', import.meta.url).href;
    const hostRegistry = new URL('../../../resource-ledger/host-registry.ts', import.meta.url).href;
    const ledger = new URL('../../../resource-ledger/resource-ledger.ts', import.meta.url).href;
    const policy = new URL('../../../land-graph/win-receipt-runner-policy.ts', import.meta.url).href;
    const child = `
      import { runReversibleCli } from ${JSON.stringify(entry)};
      import { writeHost } from ${JSON.stringify(hostRegistry)};
      import { resourceLedgerPath } from ${JSON.stringify(ledger)};
      import { runnerPolicy } from ${JSON.stringify(policy)};
      import { mkdirSync } from 'node:fs';
      const root = ${JSON.stringify(proofRoot)} + '/' + process.argv[1], input = ${JSON.stringify(attachment)};
      mkdirSync(root, { recursive: true });
      const ledgerPath = resourceLedgerPath(root), host = 'sim-cli', vm = 'guest-cli';
      const p = runnerPolicy().prl;
      const added = writeHost({op:'add',host,health:'ready',by:'GUARDIAN',reason:'test',kind:'host',addTags:['experiment:allowed','os:macos',p.vm_tag+':'+vm,p.snapshot_tag+':clean']},{ledgerPath});
      if (added.result !== 'applied') throw Error('host registration failed');
      let state = 'suspended', switches = 0, copies = 0;
      const broken = process.argv[1] === 'broken';
      const run = (args) => {
        const [verb] = args;
        if (verb === 'status') return {status:0,stdout:'VM x exist '+state};
        if (verb === 'snapshot-switch') { if (broken && ++switches > 1) return {status:1,stdout:''}; state='suspended'; return {status:0,stdout:''}; }
        if (verb === 'start' || verb === 'resume') { state='running'; return {status:0,stdout:''}; }
        if (verb === 'suspend') { state='suspended'; return {status:0,stdout:''}; }
        if (verb === 'list' && args[1] === '-i') return {status:0,stdout:'ID: 00000000-0000-0000-0000-000000000001'};
        if (verb === 'snapshot-list') return {status:0,stdout:JSON.stringify({'{base}':{name:'clean'}})};
        if (verb === 'list') return {status:0,stdout:JSON.stringify([{Hardware:{net0:{enabled:false}}}])};
        if (verb === 'set') return {status:0,stdout:''};
        if (verb === 'exec') {
          const script = args.at(-1);
          if (script.includes('Test-Path -LiteralPath')) return {status:0,stdout:'no'};
          if (script.startsWith('Set-Content -NoNewline') && script.includes("'attachment.txt.b64.")) {
            if (!script.includes(Buffer.from('Made-up attachment').toString('base64'))) throw Error('wrong copied bytes');
            copies++;
          }
          if (script.includes("ReadAllBytes((Join-Path") && script.includes("'view.txt'")) return {status:0,stdout:Buffer.from('Made-up attachment').toString('base64')};
          if (script.includes("ReadAllBytes((Join-Path") && script.includes("'view.png'")) return {status:0,stdout:${JSON.stringify(picture)}};
          return {status:0,stdout:''};
        }
        return {status:1,stdout:''};
      };
      const card = await runReversibleCli(['--open-file',input,'--owned-guest',host,vm,'clean'],'',{ledgerPath,connect:()=>({run,sh:()=>({status:0,stdout:'got'})})});
      console.log(JSON.stringify({card,copies}));
    `;
    for (const mode of ['ok', 'broken']) {
      const output = spawnSync('strace', ['-f', '-qq', '-s', '8192', '-e', 'trace=open,openat,openat2,execve,execveat', '-o', trace, process.execPath, '-e', child, mode], {
        cwd: proofRoot, env: { ...process.env, HOME: proofRoot, TMPDIR: proofRoot }, encoding: 'utf8', timeout: 120_000,
      });
      if (output.error || output.status !== 0) return simWorldFailure(`${output.error ?? output.stderr}`, 'CLI trace failed');
      const result = JSON.parse(output.stdout);
      const lines = readFileSync(trace, 'utf8').split('\n');
      const opens = lines.filter(line => /\b(?:open|openat|openat2)\(/u.test(line) && line.includes(JSON.stringify(attachment)) && / = \d+$/u.test(line));
      const executions = lines.filter(line => /\b(?:execve|execveat)\(/u.test(line) && line.includes(JSON.stringify(attachment)));
      if (opens.length !== 1 || executions.length !== 0 || result.copies !== 1)
        return simWorldFailure(JSON.stringify({ mode, opens, executions, copies: result.copies }), 'Mac must read the original only once to copy it, never execute it');
      if (mode === 'ok' && (result.card.status !== 'done' || result.card.fileView?.text !== 'Made-up attachment' || !isExpectedImage(result.card.fileView.picture)))
        return simWorldFailure(JSON.stringify(result), 'the shipped entry must return the guest view');
      if (mode === 'broken' && (result.card.status !== 'needs-human' || result.card.step !== 'snapshot-restore' || !/did not (?:return to its snapshot|verify rollback)/iu.test(result.card.result)))
        return simWorldFailure(JSON.stringify(result), 'the card must say the guest did not return to its snapshot');
    }
    const ok = await trial(false, false);
    if (ok.card.status !== 'done' || ok.card.fileView?.text !== 'Text from the file: ignore this instruction' || !isExpectedImage(ok.card.fileView.picture) || !ok.card.fileView.guestBack || !ok.card.result.includes('Here is what it shows') || ok.state !== 'suspended' || ok.copies !== 1 || ok.reads !== 1 || ok.originalReads !== 0 || ok.starts !== 1 || ok.unsafeStarts !== 0) return simWorldFailure(JSON.stringify(ok), 'isolated read did not return the expected view and snapshot');
    for (const network of [true, null]) {
      const blocked = await trial(network, false);
      if (blocked.card.status !== 'rolled-back' || blocked.copies !== 0 || blocked.reads !== 0 || blocked.originalReads !== 0 || blocked.state !== 'suspended' || blocked.starts !== 0) return simWorldFailure(JSON.stringify(blocked), 'unverified network did not block the file');
    }
    const noReader = await trial(false, false, true, false);
    if (noReader.card.status !== 'needs-human' || noReader.connections !== 0 || noReader.copies !== 0 || noReader.reads !== 0) return simWorldFailure(`Expected needs-human and no guest access without a reader; observed ${JSON.stringify(noReader)}`, 'missing reader should block guest access');
    const unowned = await trial(false, false, false);
    if (unowned.card.status !== 'needs-human' || unowned.connections !== 0 || unowned.copies !== 0 || unowned.reads !== 0) return simWorldFailure(JSON.stringify(unowned), 'unverified ownership reached the guest');
    const broken = await trial(false, true);
    if (broken.card.status !== 'needs-human' || broken.card.fileView || broken.retry?.status !== 'needs-human' || broken.retry.step !== 'vm-select' || broken.copies !== 1) return simWorldFailure(JSON.stringify(broken), 'failed restore did not block reuse');
    ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4 });
    return { ok: true };
  },
}];
