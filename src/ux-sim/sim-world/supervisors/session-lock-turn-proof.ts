import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// The provider is the external boundary. The session turn, persistence, lock,
// worker and log sink below are the shipped implementation in one process.
export function measureSessionLockTurn(root: string): string | null {
  const state = join(root, 'turn-state');
  mkdirSync(state, { recursive: true });
  const arm = join(root, 'turn-unlink-arm');
  const preload = join(root, 'turn-unlink-fault.cjs');
  writeFileSync(preload, `const fs = require('node:fs'); const original = fs.unlinkSync; let failed = false; fs.unlinkSync = function(path, ...args) { if (!failed && typeof path === 'string' && path.endsWith('.jsonl.lock') && fs.existsSync(${JSON.stringify(arm)})) { failed = true; throw Object.assign(new Error('simulated unlink EACCES'), {code:'EACCES'}); } return original.call(fs, path, ...args); }; require('node:module').syncBuiltinESMExports();`);
  const session = resolve(import.meta.dir, '../../../session/index.ts');
  const chat = resolve(import.meta.dir, '../../../session/chat.ts');
  const lock = resolve(import.meta.dir, '../../../session/session-lock.ts');
  const log = resolve(import.meta.dir, '../../../debug/log.ts');
  const worker = join(root, 'turn-holder.ts');
  writeFileSync(worker, `import { parentPort, workerData } from 'node:worker_threads'; import { acquireSessionLock } from ${JSON.stringify(lock)}; const h = acquireSessionLock(workerData.id, workerData.root); parentPort.postMessage('held'); parentPort.once('message', () => { h.release(); parentPort.postMessage('released'); });`);
  const script = `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    import { Worker } from 'node:worker_threads';
    import { createSession, loadSession } from ${JSON.stringify(session)};
    import { runTurn } from ${JSON.stringify(chat)};
    import { sessionLockPath } from ${JSON.stringify(lock)};
    import { debug, compactForLog } from ${JSON.stringify(log)};
    const logs = []; debug.registerSink({name:'turn-proof', emit(rec) { logs.push(rec); }});
    const provider = { name:'scene-provider', defaultModel:'scene-model', available:()=>true,
      async *chat() { yield 'scene reply'; },
      async *streamChat() { yield {type:'text', delta:'scene reply'}; }
    };
    const config = {chat:{},llm:{provider:provider.name,model:provider.defaultModel,memoryJudge:{enabled:false,crossRecall:false}}};
    const s = createSession({title:'turn proof',provider:provider.name,model:provider.defaultModel});
    const root = process.env.ELANOUS_SESSION_ROOT;
    const path = sessionLockPath(s.id, root);
    const opts = {sessionId:s.id, userConfig:config, provider, systemPrompt:'test', skipMemoryInjection:true};
    const first = await runTurn({...opts,userText:'first question',onDelta:()=>writeFileSync(${JSON.stringify(arm)}, '')});
    const firstMessages = loadSession(s.id)?.messages.map(m=>[m.role,m.content]);
    const leaked = existsSync(path), owner = leaked ? readFileSync(path,'utf8') : null;
    const logged = logs.some(r=>r.category==='session.lock' && r.event==='remove-failed' && r.data?.path===compactForLog(path) && r.data?.stage==='release' && r.data?.code==='EACCES');
    const start = Date.now();
    const second = await runTurn({...opts,userText:'second question'});
    const elapsed = Date.now()-start;
    const messages = loadSession(s.id)?.messages.map(m=>[m.role,m.content]);
    const w = new Worker(${JSON.stringify(worker)}, {workerData:{id:s.id,root}});
    await new Promise((ok,fail)=>{w.once('message',ok);w.once('error',fail);});
    const before = readFileSync(path,'utf8'); let error = null;
    try { await runTurn({...opts,userText:'blocked question'}); } catch(e) { error = {name:e.name,message:e.message}; }
    const after = existsSync(path) ? readFileSync(path,'utf8') : null;
    const blockedMessages = loadSession(s.id)?.messages.map(m=>[m.role,m.content]);
    w.postMessage('release'); await new Promise((ok,fail)=>{w.once('message',ok);w.once('error',fail);});
    console.log(JSON.stringify({pid:process.pid,path,first:first.text,firstMessages,leaked,owner,logged,second:second.text,elapsed,messages,before,after,error,blockedMessages}));
  `;
  const child = Bun.spawnSync([process.execPath, '-e', script], {
    env: { ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SESSION_ROOT: join(state, 'sessions'), ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_RESPONSE: 'scene reply', BUN_OPTIONS: `--preload ${preload}` }, timeout: 30_000,
  });
  if (child.exitCode !== 0) {
    const stderr = child.stderr.toString();
    const timeout = stderr.match(/SessionLockTimeoutError: timed out after[^\n]*/)?.[0];
    return `${timeout ? 'U1 second turn output and saved messages' : 'whole result'}: expected both session turns completed before the worker-held turn, observed ${timeout ?? `child exit ${child.exitCode}`}. ${stderr.replaceAll('\n', ' | ')}`;
  }
  let o: any;
  try { o = JSON.parse(child.stdout.toString().trim()); } catch { return `whole result: expected turn observations as JSON, observed ${JSON.stringify(child.stdout.toString())}`; }
  const first = [['user', 'first question'], ['assistant', 'scene reply']];
  const second = [...first, ['user', 'second question'], ['assistant', 'scene reply']];
  if (o.first !== 'scene reply' || JSON.stringify(o.firstMessages) !== JSON.stringify(first)) return `whole result: expected the first real turn and persisted reply ${JSON.stringify(first)}, observed ${JSON.stringify({text:o.first,messages:o.firstMessages})}`;
  if (!o.leaked || !o.owner?.startsWith(String(o.pid)) || !o.logged) return `${!o.logged ? `U1 release log match after the first turn: expected release EACCES log, observed ${JSON.stringify(o.logged)}\u2028` : ''}whole result: expected the live-pid lock and release EACCES log immediately after the first reply, observed ${JSON.stringify({leaked:o.leaked,owner:o.owner,pid:o.pid,logged:o.logged})}`;
  if (o.second !== 'scene reply' || o.elapsed >= 10_000 || JSON.stringify(o.messages) !== JSON.stringify(second)) return `U1 second turn output and saved messages: expected the next real reply saved within 10000ms as ${JSON.stringify(second)}, observed ${JSON.stringify({text:o.second,elapsed:o.elapsed,messages:o.messages})}`;
  if (!o.before?.startsWith(String(o.pid)) || o.before !== o.after || o.error?.name !== 'SessionLockTimeoutError' || JSON.stringify(o.blockedMessages) !== JSON.stringify(second)) return `whole result: expected the same-pid worker lock unchanged and the blocked turn to time out without a save, observed ${JSON.stringify({pid:o.pid,before:o.before,after:o.after,error:o.error,messages:o.blockedMessages})}`;
  return null;
}
