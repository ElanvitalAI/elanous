# Atelier Motion Lecture

**S:** Lecture recordings need a delivery folder with chapters, Korean subtitles and a summary.
**C:** Frames alone cannot establish speech or subtitle timing; the shared AV adapter is not present on this base.
**Q:** How can the application deliver verified events without inventing audio evidence or opening another paid path?
**A:** Run `graphs/lecture/motion-lecture.yaml` with `recording`, `durationSec` and `consent` (`own` or `consenting`).
The registered `kit:motion-lecture` entry checks consent before calling `perceive.av`, aligns slide/speaker boundaries
with speech, preserves Korean cue timestamps, and writes a unique delivery folder under the run artifacts directory.
It contains `chapters.json`, `subtitles.ko.srt`, `summary.md` (extractive) and `manifest.json` (completion marker).

The authorized interface stub currently returns `adapter-unavailable`; it makes **zero paid calls** and reads no credentials.
When WEAVE-PERCEIVE-AV-ADAPTER lands, replace the default `perceiveAv` transport with its metered entry point.
Only that adapter may read vault handles, reserve the shared monthly budget and record per-call tokens/cost.
The shared default and GUARDIAN-owned ops key are registered in `multimodal-perception.yaml` / `ops-values.yaml`.
Budget refusal and key-missing responses retain their reason and become handoff cards. Frame-only results never claim subtitles.
The application does not itself verify vault availability or the spend meter. Its stub must not be used to claim live AV perception.

Observation: `motion.lecture` delivery/handoff logs and the manifest. Decision basis: consent, event timing/language,
slide/speaker/speech evidence and `graphs/policies/motion-lecture.yaml`. Recovery: a specific handoff, retry through the adapter;
failed writes remove the partial folder. No covert capture or new child processes.

Proof: `supervisors/GOAL-MOTION-LECTURE-AV-DIGEST-PROOF` injects a synthetic ten-minute own lecture into the real node factory.
The fixture expects six chapters and parses written SRT timestamps against independent ±0.5-second reference times.
The budget edge tests the adapter-response boundary only; paid meter enforcement remains an upstream integration proof.
Mutation: replace speech selection with an empty array; the same happy scene must turn RED.
Process lifecycle setsid/double-fork/sync-busy/reaper/windows/inherited-fd: n/a, no processes spawned by this application.
