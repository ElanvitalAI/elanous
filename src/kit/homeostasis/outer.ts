// kit/homeostasis/outer — the outer layer: duty-SLA watchdog ⊕ recovery ladder ⊕ deputy takeover ⊕ mutual watch (대표 08:27 ①②④ ·
// 08:31 «바깥 층은 안쪽 층의 맥박을 본다» · 08:34 RUN-DOCTOR = GUARDIAN 의 대리 · COS = 알림만).
//
// One pass, run AS a watcher (graphs/policies/homeostasis.yaml ring — GUARDIAN ⇄ RUN-DOCTOR ⇄ OP), over the agents it watches:
//   ① the inner watchdog: its homeostasis heartbeat older than stale_after_sec (dead OR hung · E1) → kill the exact hung PID,
//      respawn the sidecar, one case row.
//   ② every duty from its own fact (the outer never trusts the inner's arithmetic) → judge.ts ladderStep per (agent · duty):
//      (a) self-heal: the inner's job · when the inner is dead the outer re-ticks the agent through its product door once per episode
//      (b) deputy: the declared deputy takes the single-writer lease for that duty and runs ONLY that duty's playbook (the owner's
//          recipe travels with it — playbook.ts recipe.load) until the agent's recovery signal holds N passes (hysteresis) →
//          handback · at most one handback per window
//      (c) restart: the sanctioned restart door (spec doors.restart) once per episode
//      (d) human: ONLY when (a)–(c) are spent — one decision card (what was tried · its result · the one decision needed · no
//          command hints) ⊕ one COS digest row (대표 11:41 «공지가 중요한 게 아니라 스스로 정화 · alert → 인지 → 조치»)
//      E2: an unmeasured duty never climbs and never reaches 대표 — a finding row for the fact producer's owner · E10: a slow-but-
//      progressing duty never climbs. Startup grace: a duty is not judged absent before one max_lag_min since it was first watched.
//   ③ the other watchers' liveness (outer heartbeat ⊕ a seat's mail pulse for a seat watcher — policy watcher_seats): stale past one
//      outer window since first watched → kick its outer pass through the product door (an info finding) · still stale one window
//      after the kick → one decision card.
// Every finding is a row in <state>/homeostasis/findings.jsonl (open → healed | escalated) — the KPI self_healed_ratio reads it.
// Every rung that fires is one case row in the owner's cases.jsonl ⊕ one lesson (the learn loop).
//
// 세 얼굴: 관측 = the pass report (`eln loop homeostasis outer --as <W>`) ⊕ <state>/homeostasis/ladder.json ⊕ outer/<W>.json /
//          판단 근거 = judge.ts ⊕ the spec / 수복과 인계 = inner respawn · re-tick door · deputy playbook under lease · card + digest.
import type { DutySpec, HomeostasisSpec, KitPolicy } from './spec.js';
import { judgeDuty, ladderStep, type DutyRow, type FactRead, type LadderAction, type LadderState } from './judge.js';
import type { Heartbeat } from './ledger.js';
import type { LeaseResult } from './lease.js';
import type { RunResult } from './playbook.js';

export interface OuterPorts {
  now(): Date;
  spec(id: string): HomeostasisSpec | null;
  fact(id: string, o: DutySpec['observe']): FactRead;
  heartbeat(id: string): Heartbeat | null;
  /** Current installed build identity at `<prefix>/current` (null = checkout or unreadable). */
  readonly currentBuild?: () => string | null;
  /** Gracefully drain and stop a drifted inner sidecar by exact PID before respawning. Default falls back to `kill(pid)`. */
  readonly drainInner?: (id: string, pid: number) => boolean;
  /** Report or resolve an incident (e.g. `loops.sidecar-stale-install`) in the federation incident ledger. */
  readonly reportIncident?: (row: { readonly key: string; readonly owner: string; readonly detail: string; readonly resolved?: boolean; readonly antigen?: string }) => void;
  /** The pid of the agent's inner sidecar (pidfile) · null = none recorded. */
  innerPid(id: string): number | null;
  /** True only for a live process that IS this agent's sidecar (never another pid). */
  isInner(id: string, pid: number): boolean;
  kill(pid: number): boolean;
  spawnInner(id: string): { ok: boolean; line: string };
  door(argv: readonly string[]): { ok: boolean; line: string };
  readLadder(): Record<string, LadderState>;
  writeLadder(s: Record<string, LadderState>): void;
  acquire(key: string, holder: string, ttlMin: number): LeaseResult;
  /** Extend a grant the caller holds under token `gen` (the deputy's standing lease across passes). */
  renew(key: string, holder: string, gen: number, ttlMin: number): LeaseResult;
  /** Release only the grant token `gen` names (no token-less release). */
  release(key: string, holder: string, gen: number): boolean;
  /** `onStep` runs after every node — the caller keeps its single-execution lease alive (and stops when it is lost). */
  playbook(owner: string, duty: DutySpec, by: string, degraded: boolean, spec: HomeostasisSpec, onStep?: () => void): RunResult;
  /** One Telegram card through the notify door (deduped by key · true = sent this pass). */
  card(key: string, line: string, repeatMin: number): boolean;
  /** One digest row to the COS gate (notification only). */
  digest(line: string): void;
  record(agent: string, kind: string, subject: string, why: string, extra: Record<string, unknown>): void;
  /** Duty facts on transition (the port keeps the last state per agent · duty). */
  facts(agent: string, rows: readonly DutyRow[], at: string): void;
  outerBeat(as: string, at: string, summary: string): void;
  /** Last outer heartbeat time per watcher (null = never). */
  peerBeat(as: string): string | null;
  peerProgress?(as: string): string | null;
  /** The address of a loop agent id (the deputy's lease holder name). */
  address(id: string): string;
  /** Is the agent's wake trigger registered (not retired) in the trigger registry? null = the registry could not be read. */
  triggerRegistered(id: string): boolean | null;
  /** Persistent marks of THIS watcher's passes (first-watched times · peer kicks · open findings) — one small JSON map per watcher,
   *  so concurrent passes of different watchers never overwrite each other's marks. */
  readMarks(as: string): Record<string, string>;
  writeMarks(as: string, m: Record<string, string>): void;
  /** One finding row (findings.jsonl) ⊕ one digest row to `to` — a ledger line, never a Telegram message. */
  finding(row: FindingRow): void;
  /** A seat's own liveness (its newest sent mail · null = none) — a seat watcher never writes a loop-agent heartbeat. */
  seatPulse(seat: string): string | null;
}
export interface FindingRow { readonly at: string; readonly id: string; readonly kind: string; readonly owner: string; readonly event: 'open' | 'healed' | 'escalated' | 'info'; readonly human: boolean; readonly line: string; readonly to: string }
export interface OuterRow { readonly agent: string; readonly duty: string; readonly state: string; readonly rung: string; readonly actions: readonly LadderAction[]; readonly line: string }
export interface OuterReport { readonly as: string; readonly at: string; readonly rows: readonly OuterRow[]; readonly inner: readonly string[]; readonly peers: readonly string[]; readonly cards: number }

const MIN = 60_000;
const ladderKey = (agent: string, duty: string): string => `${agent}/${duty}`;
const leaseKey = (agent: string, duty: string): string => `${agent}.${duty}`;

/** The trail of an episode for its decision card — what the system already tried (no command hints for a human · 대표 11:41). */
export function episodeTrail(s: LadderState | undefined, deputy: string | null, startedAt?: string | null): string {
  if (!s) return '시도 없음';
  const t = (iso: string | null | undefined) => (iso ? iso.slice(11, 16) + 'Z' : '');
  return [`① 재틱 ${t(startedAt ?? s.since)}`, s.deputySince ? `② 대리 ${deputy ?? '?'} ${t(s.deputySince)}~` : null, s.restartAt ? `③ 재기동 문 ${t(s.restartAt)}` : null].filter(Boolean).join(' · ');
}

export function outerPass(as: string, watched: readonly string[], policy: KitPolicy, p: OuterPorts): OuterReport {
  const now = p.now(); const at = now.toISOString(); const nowMs = now.getTime();
  const ladder = p.readLadder();
  const marks = p.readMarks(as.toUpperCase());
  /** When `key` was first watched (startup grace counts from here — the ladder or the agent may be brand new). */
  const firstSeen = (key: string): number => { const k = `seen:${key}`; if (!marks[k]) marks[k] = at; return Date.parse(marks[k]!); };
  const rows: OuterRow[] = []; const innerLines: string[] = []; let cards = 0;
  const card = (key: string, line: string, repeat: number): boolean => { if (!p.card(key, line, repeat)) return false; cards++; p.digest(line); return true; };
  const finding = (id: string, kind: string, owner: string, event: FindingRow['event'], line: string, human = false) => p.finding({ at, id, kind, owner, event, human, line, to: owner });
  for (const id of watched) {
    const spec = p.spec(id);
    // a contract / wiring gap is a finding for its owner to repair — not a 대표 message
    if (!spec) { if (!marks[`open:unadopted:${id}`]) { marks[`open:unadopted:${id}`] = at; finding(`unadopted:${id}`, 'contract', id.toUpperCase(), 'open', `${id}: homeostasis 계약 없음/거부 — 감시 불가`); } continue; }
    if (marks[`open:unadopted:${id}`]) { delete marks[`open:unadopted:${id}`]; finding(`unadopted:${id}`, 'contract', spec.address, 'healed', `${spec.address} homeostasis 계약 읽힘`); }
    // ⓪ the wake trigger: an agent nothing ticks is a contract failure (12-05 dump «등록된 트리거 없음»)
    const reg = p.triggerRegistered(id);
    if (reg === false && !marks[`open:no-trigger:${id}`]) { marks[`open:no-trigger:${id}`] = at; finding(`no-trigger:${id}`, 'wiring', spec.address, 'open', `${spec.address} 의 깨움 트리거 ${spec.trigger ?? '(미선언)'} 가 레지스트리에 없다`); }
    else if (reg === true && marks[`open:no-trigger:${id}`]) { delete marks[`open:no-trigger:${id}`]; finding(`no-trigger:${id}`, 'wiring', spec.address, 'healed', `${spec.address} 깨움 트리거 등록됨`); }
    // ① the inner watchdog (E1: stale = dead or hung) + SIDECAR-RAIL-RESPAWN (binary version drift against current)
    const hb = p.heartbeat(id);
    const hbAgeSec = hb ? (nowMs - Date.parse(hb.at)) / 1000 : Number.POSITIVE_INFINITY;
    const innerDead = !(hbAgeSec <= spec.inner.staleAfterSec);
    const wantBuild = p.currentBuild?.() ?? null;
    const hbBuild = hb?.build ?? null;
    const innerDrifted = !innerDead && wantBuild !== null && hbBuild !== null && hbBuild !== wantBuild;
    const recordDriftIncident = (fromBuild: string, toBuild: string, respawnOk: boolean) => {
      const detail = `${spec.address} 사이드카 버전 드리프트 (${fromBuild} → ${toBuild}) → 드레인 후 재기동 · ${respawnOk ? 'ok' : 'fail'}`;
      marks[`open:sidecar-drift:${id}`] = `${fromBuild}->${toBuild}`;
      finding(`sidecar-stale-install:${id}@${fromBuild}->${toBuild}`, 'sidecar-stale-install', spec.address, 'open', detail);
      p.reportIncident?.({ key: `loops.sidecar-stale-install:${id}`, owner: spec.address, detail, antigen: 'loops.sidecar-stale-install' });
    };
    // Hold the restart lease until the new sidecar has time to write its heartbeat.
    const restart = (innerDead || innerDrifted) ? p.acquire(`${id}.inner-restart`, as.toUpperCase(), spec.ladder.leaseMin) : null;
    if (restart && !restart.ok) {
      innerLines.push(`${id}: restart held by ${restart.holder}`);
    } else if (innerDead) {
      const pid = p.innerPid(id);
      let line = hb ? `heartbeat ${Math.round(hbAgeSec)}s old` : 'no heartbeat';
      if (hbBuild !== null && wantBuild !== null && hbBuild !== wantBuild) line += ` · stale build ${hbBuild} != current ${wantBuild}`;
      const stopped = pid === null || !p.isInner(id, pid) || (p.drainInner ? p.drainInner(id, pid) : p.kill(pid));
      if (pid !== null) line += ` · old pid ${pid} ${stopped ? 'stopped' : 'stop failed'}`;
      const s = stopped ? p.spawnInner(id) : { ok: false, line: 'old inner still running' }; line += ` · respawn ${s.ok ? 'ok' : 'fail'} ${s.line}`;
      if (!s.ok && restart?.ok) p.release(`${id}.inner-restart`, as.toUpperCase(), restart.gen);
      innerLines.push(`${id}: ${line}`);
      p.record(id, 'homeostasis', `inner:${id}`, `inner watchdog stale → respawn (by ${as})`, { rung: 'inner-restart', line });
      if (hbBuild !== null && wantBuild !== null && hbBuild !== wantBuild) recordDriftIncident(hbBuild, wantBuild, s.ok);
    } else if (innerDrifted) {
      const pid = p.innerPid(id);
      let line = `stale build ${hbBuild} != current ${wantBuild}`;
      const stopped = pid === null || !p.isInner(id, pid) || (p.drainInner ? p.drainInner(id, pid) : p.kill(pid));
      if (pid !== null) line += ` · drained pid ${pid} ${stopped ? 'ok' : 'fail'}`;
      const s = stopped ? p.spawnInner(id) : { ok: false, line: 'old inner still running' }; line += ` · respawn ${s.ok ? 'ok' : 'fail'} ${s.line}`;
      if (!s.ok && restart?.ok) p.release(`${id}.inner-restart`, as.toUpperCase(), restart.gen);
      innerLines.push(`${id}: ${line}`);
      p.record(id, 'homeostasis', `sidecar-stale-install:${id}`, `sidecar version drift ${hbBuild} -> ${wantBuild} → drained & respawned (by ${as})`, {
        rung: 'inner-restart', antigen: 'loops.sidecar-stale-install', fromBuild: hbBuild!, toBuild: wantBuild!, line,
      });
      recordDriftIncident(hbBuild!, wantBuild!, s.ok);
    } else if (marks[`open:sidecar-drift:${id}`]) {
      const prevDrift = marks[`open:sidecar-drift:${id}`]!;
      delete marks[`open:sidecar-drift:${id}`];
      const healedLine = `${spec.address} 사이드카 버전 드리프트 해소 (${prevDrift} · ${wantBuild ?? hbBuild ?? 'current'})`;
      finding(`sidecar-stale-install:${id}@${prevDrift}`, 'sidecar-stale-install', spec.address, 'healed', healedLine);
      p.reportIncident?.({ key: `loops.sidecar-stale-install:${id}`, owner: spec.address, detail: healedLine, resolved: true, antigen: 'loops.sidecar-stale-install' });
    }
    // ② duties from their own facts
    const duties = spec.duties.map(d => judgeDuty(d, p.fact(id, d.observe), d.progress ? p.fact(id, d.progress) : null, nowMs));
    p.facts(id, duties, at);
    const rec = spec.recoversBy ? duties.find(d => d.id === spec.recoversBy) : undefined;
    const recovered = !innerDead && rec?.state === 'ok';
    const unmeasured: string[] = []; const human: string[] = []; const humanKeys: Array<{ key: string; duty: string }> = [];
    for (const d of spec.duties) {
      const row = duties.find(r => r.id === d.id)!;
      const key = ladderKey(id, d.id);
      const canDeputy = !!spec.deputy && !!d.playbook && d.id !== spec.recoversBy;
      const watchedFor = (nowMs - firstSeen(key)) / MIN;
      const leaseGen = ladder[key]?.leaseGen ?? null;   // the deputy's grant token from an earlier pass (ladderStep does not carry it)
      const prev = ladder[key];
      // startup grace (coord COORD-HOMEOSTASIS-NO-FALSE-ALARM): a fact absent while the duty has not had one full window since it
      // was first watched is not judged at all — the ladder is not touched (no card window starts), the producer may simply not
      // have run yet
      if (row.state === 'unmeasured' && watchedFor < d.maxLagMin) { rows.push({ agent: id, duty: d.id, state: row.state, rung: prev?.rung ?? 'ok', actions: [], line: `startup grace ${Math.round(watchedFor)}/${d.maxLagMin}m · ${row.why}` }); continue; }
      const { next, actions } = ladderStep(ladder[key] ?? null, { duty: row, recovered, canDeputy, restartsExhausted: !!hb?.restartsExhausted && !innerDead }, spec.ladder, now);
      ladder[key] = leaseGen !== null && next.rung === 'deputy' ? { ...next, leaseGen } : next;
      const lines: string[] = [];
      const fid = `${key}#${ladder[key]!.episode}`;
      // the finding ledger: an episode opens at its first rung · closes healed (no human) or escalated (a decision card went out)
      if (!marks[`open:${key}`] && actions.some(a => a === 'self-heal' || a === 'deputy-takeover' || a === 'restart' || a === 'human-card')) { marks[`open:${key}`] = fid; marks[`start:${key}`] = at; finding(fid, 'duty', spec.address, 'open', `${d.id} ${row.why}`); }
      if (actions.includes('resolve') && marks[`open:${key}`]) {
        const human = !!marks[`human:${key}`];
        finding(marks[`open:${key}`]!, 'duty', spec.address, 'healed', `${d.id} 회복 — ${human ? '사람 결정 뒤' : '스스로'} · ${episodeTrail(prev, spec.deputy ? p.address(spec.deputy) : null, marks[`start:${key}`])}`, human);
        delete marks[`open:${key}`]; delete marks[`human:${key}`]; delete marks[`start:${key}`];
      }
      for (const a of actions) {
        if (a === 'self-heal') {
          if (innerDead && (ladder[key]!.since === at)) { const r = p.door(spec.doors.tick.map(x => x.replaceAll('{id}', id))); lines.push(`outer re-tick ${r.ok ? 'ok' : 'fail'}`); }
          else lines.push('inner self-heal');
          if (ladder[key]!.since === at) p.record(id, 'homeostasis', `duty:${d.id}`, `rung a self-heal · ${row.why}`, { rung: 'self-heal', duty: d.id, by: as });
        } else if (a === 'deputy-takeover' || a === 'deputy-run') {
          const holder = p.address(spec.deputy!);
          // S6 «no double action»: two watchers see the same rung — only the deputy's own watcher runs the kit; another watcher
          // (OP) runs it only while the deputy's outer heartbeat is stale (the deputy itself is down)
          if (as.toUpperCase() !== holder) {
            const dl = p.peerBeat(holder); const dAge = dl ? (nowMs - Date.parse(dl)) / MIN : Number.POSITIVE_INFINITY;
            if (dAge <= policy.outerStaleAfterMin) { lines.push(`left to ${holder}'s own pass`); if (a === 'deputy-takeover') p.record(id, 'homeostasis', `duty:${d.id}`, `rung b deputy ${holder} takes ${d.id} — ${row.why} (seen by ${as})`, { rung: 'deputy', duty: d.id, deputy: holder, recipe: d.recipe }); continue; }
          }
          // the standing grant is renewed only under its own token · a lost / missing token = a fresh acquire (a live lease, even of
          // the same holder name, refuses — no token-less re-entry)
          let l = leaseGen !== null ? p.renew(leaseKey(id, d.id), holder, leaseGen, spec.ladder.leaseMin) : null;
          if (!l || !l.ok) l = p.acquire(leaseKey(id, d.id), holder, spec.ladder.leaseMin);
          if (l.ok) ladder[key] = { ...ladder[key]!, leaseGen: l.gen };
          // one execution = one fresh `<key>.run` grant (acquire never re-enters) — two passes holding the same standing token never
          // run the playbook together
          const run = l.ok ? p.acquire(`${leaseKey(id, d.id)}.run`, holder, spec.ladder.leaseMin) : null;
          if (l.ok && run && !run.ok) { lines.push(`deputy run in progress elsewhere (${run.holder}) — yielded`); continue; }
          if (!l.ok) { lines.push(`deputy yielded (lease ${l.holder})`); if (a === 'deputy-takeover') p.record(id, 'homeostasis', `duty:${d.id}`, `rung b yielded — lease held by ${l.holder}`, { rung: 'deputy-yielded', duty: d.id, holder: l.holder }); continue; }
          let r: ReturnType<OuterPorts['playbook']>;
          // the `.run` grant is renewed after every node under its own token — a run longer than lease_min keeps it; a lost renew
          // (fenced) stops the run at the next node, so two executions never overlap past one node
          const runKey = `${leaseKey(id, d.id)}.run`;
          const onStep = () => { if (run?.ok && !p.renew(runKey, holder, run.gen, spec.ladder.leaseMin).ok) throw new Error(`run lease ${runKey} lost — stopped`); };
          try { r = p.playbook(id, d, holder, true, spec, onStep); }
          catch (e) { lines.push(`deputy ${holder} stopped: ${(e as Error).message.slice(0, 120)}`); continue; }
          finally { if (run?.ok) p.release(runKey, holder, run.gen); }
          lines.push(`deputy ${holder} ${r.playbook}${r.usedDefault ? '(default)' : ''} ${r.trail.slice(-3).join(',')}`);
          if (a === 'deputy-takeover') p.record(id, 'homeostasis', `duty:${d.id}`, `rung b deputy ${holder} takes ${d.id} — ${row.why}`, { rung: 'deputy', duty: d.id, deputy: holder, playbook: r.playbook, usedDefault: r.usedDefault, recipe: d.recipe, brief: `homeostasis/briefs/${id}.${d.id}.md` });
        } else if (a === 'restart') {
          // step 3 — the sanctioned restart door (spec doors.restart) · then re-measured by the next passes
          const r = p.door(spec.doors.restart.map(x => x.replaceAll('{id}', id)));
          lines.push(`restart door ${r.ok ? 'ok' : 'fail'}`);
          p.record(id, 'homeostasis', `duty:${d.id}`, `rung c restart door — ${row.why}`, { rung: 'restart', duty: d.id, by: as, line: r.line });
        } else if (a === 'handback') {
          const holder = p.address(spec.deputy!);
          // no token → no release: the grant (if any) simply expires after lease_min — a token-less handback never frees a newer grant
          if (leaseGen !== null) p.release(leaseKey(id, d.id), holder, leaseGen); else lines.push('no lease token — left to expire');
          ladder[key] = { ...ladder[key]!, leaseGen: null };
          lines.push(`handback ${holder} → ${spec.address}`);
          p.record(id, 'homeostasis', `duty:${d.id}`, `handback ${holder} → ${spec.address} (${spec.ladder.handbackHealthySamples} healthy passes)`, { rung: 'handback', duty: d.id, deputy: holder });
        } else if (a === 'human-card') {
          human.push(`${d.id} ${row.lagMin ?? '?'}분/${row.maxLagMin}분 · ${episodeTrail(ladder[key], spec.deputy ? p.address(spec.deputy) : null, marks[`start:${key}`])}`);
          humanKeys.push({ key, duty: d.id });
          p.record(id, 'homeostasis', `duty:${d.id}`, `rung d decision card — ${row.why}`, { rung: 'human', duty: d.id });
        }
        // E2 ⊕ startup grace: an absent fact is not judged before one duty window since it was first watched · then it is a finding
        // for the fact producer's owner (repair the producer) — never a 대표 message
        else if (a === 'unmeasured-card') unmeasured.push(`${d.id}(${row.why})`);
        else if (a === 'resolve') { lines.push('resolved'); p.record(id, 'homeostasis', `duty:${d.id}`, `resolved — ${row.why}`, { rung: 'resolve', duty: d.id }); }
        else if (a === 'slow-note') lines.push('slow but progressing — no takeover');
      }
      rows.push({ agent: id, duty: d.id, state: row.state, rung: next.rung, actions, line: lines.join(' · ') || row.why });
    }
    // the ONLY 대표 message of a duty: the ladder is spent (re-tick · deputy · restart door) — what was tried, its result, one decision
    // one decision per agent per human_repeat_min — a second duty exhausting inside the window is the same agent, the same decision
    const sent = human.length > 0 && card(`homeostasis-human:${id}`, `[homeostasis · ${as}] ${spec.address} 의무 회복 실패 — 시도: ${human.join(' / ')} · 결과: 아직 SLA 밖 · 결정 필요: ${spec.address} 를 사람이 직접 들여다볼지(자원·두뇌·코드 결함)`, spec.ladder.humanRepeatMin);
    // escalated only when the decision card actually went out (a suppressed repeat is not a new human hand-off)
    if (sent) for (const h of humanKeys) { marks[`human:${h.key}`] = at; if (marks[`open:${h.key}`]) finding(marks[`open:${h.key}`]!, 'duty', spec.address, 'escalated', `${h.duty} 사다리 소진 — 결정 카드`, true); }
    const um = `open:unmeasured:${id}`;
    const stillUnmeasured = duties.some(r => r.state === 'unmeasured');
    if (unmeasured.length && !marks[um]) { marks[um] = `unmeasured:${id}@${at}`; finding(marks[um]!, 'fact-producer', spec.address, 'open', `${spec.address} 의무 측정 불가 — ${unmeasured.join(' · ')} · 사실 생산자 수리 필요 · 대리 투입 안 함`); }
    else if (!stillUnmeasured && marks[um]) { finding(marks[um]!, 'fact-producer', spec.address, 'healed', `${spec.address} 의무 사실 다시 읽힘`); delete marks[um]; }
  }
  // ③ the other watchers (the watchdog has a watcher) — a seat watcher (OP) also lives by its own mail pulse
  const peers: string[] = [];
  const W = policy.outerStaleAfterMin;
  for (const w of Object.keys(policy.ring)) {
    if (w === as.toUpperCase()) continue;
    const watchedSince = firstSeen(`peer:${w}`);                            // recorded at the FIRST watch, healthy or not
    const beats = [p.peerProgress?.(w), p.peerBeat(w), policy.watcherSeats[w] ? p.seatPulse(policy.watcherSeats[w]!) : null].filter((x): x is string => !!x).map(x => Date.parse(x));
    const last = beats.length ? Math.max(...beats) : null;
    const age = last !== null ? (nowMs - last) / MIN : Number.POSITIVE_INFINITY;
    const kick = marks[`kick:${w}`];
    if (age <= W) { if (kick) { delete marks[`kick:${w}`]; delete marks[`cause:${w}`]; delete marks[`kick-result:${w}`]; finding(`watcher:${w}`, 'watcher', w, 'healed', `감시자 ${w} 맥박 복귀 (킥 ${kick.slice(11, 16)}Z 뒤 · 스스로)`); } continue; }
    if ((nowMs - watchedSince) / MIN < W) continue;                // startup grace: one outer window since first watched
    peers.push(`${w} ${last !== null ? `${Math.round(age)}m` : 'never'}`);
    if (!kick) {                                                                // act first: run that watcher's pass through its door
      const r = p.door(['loop', 'homeostasis', 'outer', '--as', w]);
      marks[`kick-result:${w}`] = `${r.ok ? 'started' : 'failed'}: ${r.line}`;
      marks[`cause:${w}`] = r.ok ? '' : r.line; // A spawn receipt is not a diagnosed failure.
      marks[`kick:${w}`] = at; finding(`watcher:${w}`, 'watcher', w, 'open', `감시자 ${w} 맥박 ${last !== null ? `${Math.round(age)}분 전` : '없음'} → 바깥 패스 킥 ${r.ok ? 'ok' : 'fail'}`);
    } else if ((nowMs - Date.parse(kick)) / MIN >= W) {
      p.writeMarks(as.toUpperCase(), marks); // Persist the attempt and cause before the transport gate reads them.
      card(`homeostasis-watcher-down:${w}`, `[homeostasis · ${as}] Watcher ${w} recovery failed. Attempt: ${marks[`kick-result:${w}`]}. Cause: ${marks[`cause:${w}`]}. Decision needed: restore the watcher manually?`, policy.emergency.cardRepeatMin);
    }
  }
  p.writeLadder(ladder);
  p.writeMarks(as.toUpperCase(), marks);
  const summary = `${rows.filter(r => r.state === 'late').length} late · ${rows.filter(r => r.rung === 'deputy').length} deputy · inner ${innerLines.length} respawn · peers down ${peers.length}`;
  p.outerBeat(as, at, summary);
  return { as, at, rows, inner: innerLines, peers, cards };
}
