# Demo project — weekly R&D rollup (fictional)

All data here is **fictional** («가상»): no real company, person or project. It is the project folder for the Elanous demo where a
CEO asks the desktop chat for this week's delayed R&D tasks and the decisions waiting for them, and the `weekly-rnd-rollup` Elan
organ collects three divisions' task sheets into one checked package.

- `context/` — what the project context receptor reads (CONTEXT-INDEX.md first).
- `tools/tasks.json` → `tools/make-xlsx.ts` regenerates the three workbooks: `bun samples/demo-projects/rnd-weekly/tools/make-xlsx.ts`.

Expected answers (for checking a run): 12 tasks · delayed 3 (PA-C · AI-C · RB-B) · at risk 3 (PA-B · AI-B · RB-C) · decisions 3
(RB-B by 12-08 12:00 · AI-B by 12-09 18:00 · PA-C by 12-10) · budget total 3,900 (백만원) · RB-B downstream: PA-C · AI-C · RB-C (depth 1) →
PA-D · GOV-M2 (depth 2) → GOV-M3 (depth 3, via PA-D).
