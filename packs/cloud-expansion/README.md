# Cloud expansion pack

Version `0.1.0` · 17 KPACK1 cards · original Korean decision summaries, `CC-BY-4.0`.

A design is complete on the person's own computer. These cards say when a part of it is worth moving to a cloud, what that costs in kind, what usually goes wrong and how to come back. No card gives an amount: prices are read again from the official page when they are shown, with the time of reading.

## Card contract

One card is one decision, not one paper. Each has eight lines: need, own computer, Google Cloud, what decides, what drives the cost, usual mistakes, coming back, and the case against. `sources` lists each page with the time it was read. `vendor` names whose column the card holds; the matching row in `graphs/policies/feature-access.yaml` says who may use it. A planning stage reads `when-cloud` first and at most four more.

## Reread queue

Run `bun scripts/cloud-card-age.ts` from the checkout to list cards oldest first, with their source links and read dates. The local `cloud-card-age-policy.json` sets the maximum age in days; a source with a missing or invalid read time makes its card's age unknown and puts it first. The limit is strict: a card exactly at the limit is not yet old. The command reads local files only. A person or hand must revisit the pages and update the card's source timestamps and content; no vendor pages are downloaded automatically.

## Parts table

[building-blocks.json](references/building-blocks.json) maps each local part (service, database, files and so on) to its cloud form, with the only four reasons that may propose a move (`person`, `size`, `always-open`, `credential+requirement`), the cost axes and when to leave. A new vendor is one more key under `clouds` and its cards; no code changes. The local form always comes first and never names a cloud.

## Sources and their terms (read 2026-12-30)

| Source | Terms | Used for |
|---|---|---|
| Google Cloud documentation | CC BY 4.0, without marks and pictures ([site policies](https://developers.google.com/terms/site-policies)) | facts and links |

No sentence, table, picture or logo of a source is copied here. Service names are used only to say which service is meant.
