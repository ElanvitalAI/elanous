// 스팟 2단계 아웃바운드 전용 워커 — the real entry point, measured in this scene.
// The proof runs the production path (queueWork → pull queue → pullLoop → runAssignment →
// the repaired worker run dir); only the relay transport is a double. No shadow mode: the
// worker, the queue and the harvest gateway are production code, and every goal-contract row
// below is measured by a line in this scene — C1 core (green only through the repaired run
// dir), E1 edge (a non-compliant input answered in the fixed shape), U1 universe (synthetic
// events injected into the actual entry point).
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { runSpotPullQueueProof } from '../supervisors/spot-pull-queue-proof.js';
import { checkSpotPullKinds } from '../supervisors/spot-pull-queue-check.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-OUTBOUND-ONLY-WORKER',
  title: 'Spot phase 2 outbound-only worker without tailnet',
  async run(ctx) {
    try {
      const proof = await runSpotPullQueueProof();
      // C1: check the requested-to-assigned mapping and the exact HQ multiset.
      checkSpotPullKinds(proof);
      // C1: the real entrance must reject both regressions, not merely pass the happy path.
      const rejects = (candidate: Parameters<typeof checkSpotPullKinds>[0], part: string): boolean => {
        try { checkSpotPullKinds(candidate); return false; }
        catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return message.includes(part);
        }
      };
      const swapped = proof.assignments.map(a => ({ ...a }));
      [swapped[0]!.assigned, swapped[1]!.assigned] = [swapped[1]!.assigned, swapped[0]!.assigned];
      if (!rejects({ ...proof, assignments: swapped }, 'assignment for')) throw new Error('C1: the real entrance accepted swapped assignment kinds');
      const duplicateReceipts = [...proof.receipts];
      duplicateReceipts[1] = duplicateReceipts[0]!;
      if (!rejects({ ...proof, receipts: duplicateReceipts }, 'HQ receipt kinds')) throw new Error('C1: the real entrance accepted duplicate HQ receipt kinds');
      // C1 · core — 시뮬 장면 GREEN(수리 끄면 RED): without the «worker run dir: resolve
      // darwin under HOME» repair the platform key is missing, the real worker cannot boot
      // («Unsupported worker platform») and this line is red.
      if (!proof.darwinRunDir) throw new Error('C1: the worker must boot through the repaired darwin run dir — the scene is red without the repair');
      // C1 · core — the real entry point finished all nine job kinds and read every terminal receipt at HQ.
      if (proof.receivedKinds.length !== 9 || new Set(proof.receivedKinds).size !== 9 || proof.receipts.length !== 9 || proof.seatMismatch.length !== 0) throw new Error(`C1: the real pull loop must finish all nine job kinds at HQ (kinds ${proof.receivedKinds.join(',')} · receipts ${proof.receipts.length} · seat mismatch ${proof.seatMismatch.join(',') || 'none'})`);
      // E1 · edge — 완료 조건을 충족하지 못한 입력: the actual entry point answers a
      // non-compliant receipt with the fixed refusal, and never accepts inbound transport.
      if (proof.invalidReceiptStatus !== 409) throw new Error(`E1: a receipt without a completed step must be answered by the actual entry point with the fixed 409 refusal, saw ${proof.invalidReceiptStatus}`);
      if (proof.inboundHits !== 0) throw new Error(`E1: the outbound-only entry point must leave every inbound transport attempt refused (${proof.inboundHits} hit)`);
      // U1 · universe — 합성 이벤트를 실제 진입점에 주입: the synthetic tool_call injected
      // into the actual entry point edited and shipped the committed marker.
      if (proof.editedMarkers.length !== 4 || proof.harvestShipped.length !== 4) throw new Error(`U1: the synthetic event injected into the actual entry point must edit and ship the committed marker (edited ${proof.editedMarkers.join(',')} · shipped ${proof.harvestShipped.join(',')})`);
      if (proof.receiptsMatched.length !== 4 || proof.queuedOk.length !== 3) throw new Error(`U1: the synthetic worker turns must end in the fixed receipt shape (matched ${proof.receiptsMatched.join(',')} · queued ok ${proof.queuedOk.join(',')})`);
      ctx.recorder.event('ops.spot.outbound-only-worker', { claim: 'C1+E1+U1', workerRunDir: proof.darwinRunDir, kinds: proof.receipts.join(','),
        invalidReceiptStatus: proof.invalidReceiptStatus, inboundHits: proof.inboundHits, editedMarkers: proof.editedMarkers.join(','), noShadowMode: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
