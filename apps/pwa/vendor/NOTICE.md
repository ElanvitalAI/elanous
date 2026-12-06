# Vendored packages

Packages here ship inside the repository so the PWA builds and runs with no network
(offline and company-network desktops). Nothing is fetched from a CDN at install or run time.

| File | Package | Source | Integrity (sha512) | License |
|---|---|---|---|---|
| `xlsx-0.20.3.tgz` | SheetJS Community Edition `xlsx` 0.20.3 | https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz | `oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==` (pinned in `apps/pwa/bun.lock`) | Apache-2.0 — full text in the tarball at `package/LICENSE` |

The npm registry copy of `xlsx` stopped at 0.18.5, which has a published advisory for crafted
files; that is why the SheetJS-hosted 0.20.3 tarball is pinned here instead.
