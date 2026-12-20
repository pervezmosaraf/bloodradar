# Phase 08 donor commitments

Only a matched donor may accept. One active commitment per donor is allowed. Single requests lock at one volunteer, other requests at units needed. The requester can cancel locked requests. Withdrawal before the deadline restores capacity at the current search stage. Decline and withdrawal are final for the pair. A commitment does not record a donation.

Apply 20261219000001_phase8_acceptance.sql once against the matching Phase 07 database before releasing the dashboard. It checks predecessor function bodies and existing commitments inside a transaction.

For isolated regression tests use Linux or WSL with PostgreSQL 17 and PostGIS as a non-root user. Set BR_SCHEMA_ROOT to the private project directory containing the full predecessor migrations, then run `bash tests/phase8-local.sh` from this checkout. The harness starts a temporary socket-only cluster. Never run fixture SQL on hosted databases.
