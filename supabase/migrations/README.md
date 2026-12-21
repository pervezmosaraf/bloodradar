# Database history and safe testing

The public checkout is not a complete hosted migration ledger. Early files contain historical schema and RLS definitions. The original Phase 06 and Phase 07 production predecessors remain with the owner. The four predecessor inputs required by the local regression harness are represented in tests/phase7-baseline.sql with historical account backfill removed and a disposable-cluster guard.

For local SQL verification, run npm run test:database. The harness creates temporary roles, PostGIS, pgcrypto and auth stubs. It loads the core schema, guarded baseline and Phases 08–12, tests behavior, then removes the temporary cluster. It never calls a hosted worker. Do not run fixture SQL or the test baseline in a hosted SQL editor.

For an existing hosted installation inspect schema, grants, deployed function bodies and cron status first. Never replay the directory, seed data or old schedule scripts. Review and apply only authorized forward changes after a backup and isolated rehearsal.

| Forward change | Scope |
| --- | --- |
| 20261219000001 | Acceptance and locking |
| 20261220000001 | Confirmation and history |
| 20261220000002 | Private inbox |
| 20261220000003 | Administration |
| 20261220000004 | Search quota |
| 20261221000001 | Expire overdue locked requests and release slots without changing confirmed donations |

Scheduling is separate. The existing production job bloodradar_phase7_emergency_cascades runs process_emergency_cascades once per minute. Preserve it.
