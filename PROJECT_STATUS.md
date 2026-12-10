# Project Status Ledger — EnterprisePilot

Weighted ledger for the `NN% complete` footer. Points: verified = full,
written-but-unverified = half, not started = 0. Update this file first,
then report the percentage. Full narrative lives in `docs/PROJECT_STATUS.md`.

| Phase                                                                           | Weight | Earned | Evidence                                                                                                  |
| ------------------------------------------------------------------------------- | -----: | -----: | --------------------------------------------------------------------------------------------------------- |
| Stages 01–04 (records, requirements, architecture, scaffold)                    |     10 |     10 | `docs/ROADMAP.md` checklist complete                                                                      |
| Stage 05 auth/RBAC/RLS + Settings (migrated, seeded, integration + E2E)         |     10 |     10 | `20261209000100..400` applied; `db:bootstrap`/`db:seed` passed                                            |
| Stage 06 inventory + ledger                                                     |     10 |     10 | `20261210000100`+`00150` applied; `/inventory` UI; integration + E2E pass                                 |
| Stage 07 sales & returns                                                        |     10 |     10 | `20261210000200` applied; `/sales` POS + returns; integration + E2E pass                                  |
| Stage 08 transfers                                                              |     10 |     10 | `20261210000300` applied; `/transfers` lifecycle; integration + E2E pass                                  |
| Stage 09 procurement                                                            |     10 |     10 | `20261210000400` applied; `/procurement` suppliers/POs/receipts; integration + E2E pass                   |
| Stage 10 reporting + CSV/JSON export                                            |     10 |     10 | `20261210000500` applied; deterministic RPCs match independent SQL; `/api/reports/export`                 |
| Stage 11 AI agents + intelligence workspace (mock mode)                         |     10 |      5 | Adapter/tools/`/intelligence` + boundary/eval tests pass in labeled mock; no live provider key configured |
| Stage 12 proposals/approvals/execution                                          |     10 |     10 | `20261210000600`/`00700` applied; `/approvals` + `/activity`; integration + E2E pass                      |
| Stage 13 daily review                                                           |      5 |    2.5 | Manual action + `/review` UI implemented and unit-covered; dedicated browser spec pending                 |
| Stage 14 security/concurrency/browser/AI-eval suites                            |      5 |    2.5 | Real-DB RLS/concurrency suites + full browser suite pass; live-provider evals pending                     |
| Stage 15 CI workflow                                                            |      5 |    2.5 | `.github/workflows/ci.yml` prepared; not yet executed on a Git remote (none configured)                   |
| Stage 16 staging deployment                                                     |      5 |      0 | Blocked: no destination provided; localhost preview is the demo environment                               |
| Stage 17 release notes/demo                                                     |      5 |    2.5 | `docs/RELEASE_NOTES.md` updated; no authorized production deployment                                      |
| Corrective migration `20261210000800` (NULL document lines) + concurrency suite |      5 |      5 | Applied and checksum-tracked; oversell/idempotency/parallel-movement races verified                       |
| Error-fix pass + sign-in hardening (hydration, DST, copy audit, lint fixes)     |      5 |      5 | Fresh `check` runs; hydration/DST/copy-audit regressions covered by tests                                 |

**Total: 100 / 115 = 87% complete** (Stages 01–10 and 12 verified end-to-end
against the hosted database; Stage 11/13/14/15/17 at half credit pending a live
AI provider key, a `/review` browser spec, a Git remote, and a deployment
destination; Stage 16 at 0 pending a staging destination).
