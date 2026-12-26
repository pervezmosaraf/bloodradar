[Release checks, scheduled tasks and recovery](docs/DELIVERY.md)

# BloodRadar handover

Use /admin/login for staff. The form validates the active profile before saving a staff session. A member account entered here receives a role-specific message.

The administration sidebar opens reports, operational controls, role management and authenticator enrollment. The original active production administrator is the sole Super Admin. Set up Two-factor login in a private browser. Keep recovery material private. Do not send test announcements to real users. See the operations section of the project state for verification and limitations.

Admin Dashboard → Incomplete Donor Profiles shows donor accounts with no donor record. Refresh after onboarding to verify the account leaves this list.

Admin Dashboard → Donor Management lists completed donor registrations. Use an isolated test admin to verify the report. Contact access here is independent of directory sharing.

Directory contacts require donor opt-in during registration or in the donor dashboard. Verify both anonymous and signed-in searches and repeat after revoking consent. Never call a donor during testing.

For locked requests, verify expiry using the stored status after a scheduled sweep. A dashboard countdown alone cannot prove slot release. See migration 20261221000001 and tests/locked-expiry.sh.

[Current status](docs/CURRENT_PROJECT_STATE.md) · [Public application](https://bloodradar-tau.vercel.app) · [Source](https://github.com/pervezmosaraf/bloodradar)

## Ownership and release

The production branch is main. The approved Supabase project is already populated. The permanent Super Admin is provisioned. Never promote an account solely on the basis of its email address. The owner retains a separate working snapshot, original migration history and maintenance toolkit. Compare the snapshot before synchronizing. Never overwrite a divergent file.

## Runtime

Next.js App Router uses Supabase Auth, PostgreSQL, PostGIS and a one-minute pg_cron job. The browser needs only the public origin and publishable key. Server actions use session cookies. Vercel production preflight also checks BLOODRADAR_PRODUCTION_PROJECT_REF. Keep privileged maintenance credentials outside the application. GitHub commits trigger automatic production builds. Verify public redirects, registration, search, dashboard roles and a non-sensitive aggregate baseline after release.

## Workflow

1. Register a requester or donor. A donor must select a coverage point. Recent donation pauses availability. The dropdown and map are preliminary matching aids.
2. A requester submits a hospital location, group, deadline and capacity. Search progresses from 3 to 5 to 10 km. Worker retries and expiration use server time.
3. [Commitments](docs/PHASE_08.md) lock at one donor in single mode or units requested otherwise. A donor cannot hold two active places. Before a donation report, withdrawal can reopen a place. Requesters can cancel locked requests.
4. [Donation confirmation](docs/PHASE_09.md) records one unit only after both participants confirm. Availability pauses and the configured cooldown starts. The donor chooses when to resume after cooldown. Existing commitments survive a pause. Clinical clearance remains with the hospital.
5. [Inbox](docs/PHASE_10.md) events stay inside the app. [Administration](docs/PHASE_11.md) supports review, flagging, suspension, reactivation, audit and worker monitoring. [Security](docs/PHASE_12.md) covers role checks, search limits and test scope.

## Maintenance and recovery

Run the checks in README.md. The read-only API check does not modify data or invoke a worker. Local SQL tests run in a temporary socket-only PostgreSQL cluster. The original hosted history predates this Git checkout. Do not infer database migration state from filenames. The production schedule is already active. See [database notes](supabase/migrations/README.md).

If an application release fails, inspect the deployment logs and compare the prior known-good SHA and schema compatibility before an authorized rollback. A Vercel rollback does not undo SQL. The 20 December logical recovery rehearsal is documented in docs/CURRENT_PROJECT_STATE.md. Before future schema work, verify a current protected backup and rehearse restore on an isolated target. Never restore the historical Phase 06 dump over live data. If credentials are exposed, obtain rotation approval, replace and verify before revocation. Keep all evidence free of secrets.

## Verification boundaries

Production tests must use authorized synthetic identities and isolate alerts. Check exact ownership before cleanup. Preserve audit records. Never test on an existing user's account. Do not replay the old Phase 07 runners. Their original development project became production. The historical course documents predate subsequent releases and are not operating instructions.

## Member profiles

Donor and requester dashboards link to /dashboard/profile. Only the authenticated owner can update their name and mobile using the existing profiles policy. No schema change. Test with two isolated accounts, reload each after saving, verify the other stays unchanged and remove both fixtures. Local tests, lint, build and disposable SQL suite passed.
