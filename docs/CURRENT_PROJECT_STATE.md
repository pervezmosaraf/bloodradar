# BloodRadar project state

See [23 December release and recovery evidence](DELIVERY.md). The Super Admin account and restricted Brevo reporting are live. The earlier setup notes below describe historical conditions.

Delivery reporting accepts a verified active production Super Admin session without requiring MFA enrollment. Existing enrolled accounts still complete their normal sign-in challenge. Sensitive mutations retain their AAL2 requirements.

## Operations console, phases 13–24

Migration 20261222000001 adds staff scopes, administration reports, a private support queue, member announcements, site settings and a separate data access log. Roles apply to existing admin accounts. Super Admin can reassign other staff, never the owner. Moderators review requests and tickets, support handles tickets and analysts receive aggregate reports. The operator's stored role and active status control access. Verified authenticators require AAL2. Enrollment is self-service. Sensitive new mutations require AAL2 even before enrollment.

Dashboard counts use Dhaka time. Reports export aggregate CSV and Excel XML, or print to PDF. District and thana are optional self-reports. Coarse map layers suppress counts below three per cell. Directory visibility is unchanged. Announcements are in-app. Brevo delivery totals require a server-only BREVO_API_KEY, never a public variable. Password recovery uses /reset-password, which must be allowed at the Auth provider. Provider logs can omit failed attempts. Backup and restore fields are manual attestations. SMTP secrets remain at the provider. Deletion tickets do not delete accounts. Maintenance pauses new registrations and leaves existing emergency access open. New requests default to a 10 km maximum unless configured otherwise.

Run npm run health:check and the disposable PostgreSQL suite including tests/operations.sh. Verify MFA only with an isolated test administrator. Do not send external mail, change production settings or broadcast real alerts in smoke tests. Clean up synthetic users and preserve security audit evidence.

## Incomplete Donor Profiles

Migration 20261221000004 adds a separate read-only report for active admins. It uses the stored profile role and absence of a donor record, independent of email verification. It separates test accounts and returns 15 entries per page. The timestamp is account creation in Dhaka time. Local regression covers permissions, test separation, pagination and completed donor exclusion.

## Donor Management

Migration 20261221000003 restricts the read-only roster to active admins in the same test scope. It excludes demos, counts donor creation dates in Dhaka time and groups trimmed, lowercased area notes. Availability excludes inactive, paused and cooldown accounts. Admins can see contact details even with directory sharing off. No coordinates or medical history are returned. The local directory tests cover role denial, scope, pagination and area counts.

## Optional directory contacts

Registration offers a separate, unchecked sharing box. A one-hour browser draft keyed to the signup account can restore the checkbox after email verification. Only the final authenticated submission can enable sharing. Onboarding runs first, so a preference failure leaves registration intact and displays a warning. The existing consent RPC and dashboard switch remain in use.

Migration 20261221000002 adds a separate donor preference, off by default. Active members can see a consenting available donor’s name and phone in new searches. Revoking removes access on subsequent searches. Emergency commitments remain separate. Run tests/directory.sh through tests/phase8-local.sh.

## Locked request expiry, 21 December 2026

The dashboard could show an expired request while the worker still skipped its locked database row. Migration 20261221000001 extends expiry selection, the row-lock recheck and retry handling to locked requests. Only the trusted worker can use the new transition after the deadline. The existing close trigger releases slots. Search expansion remains restricted to open requests. The isolated regression checks history, cooldown, slot release and the expiry notice.

Final audit on 20 December 2026, Dhaka time. Use Git history for the exact release SHA. The public alias is [bloodradar-tau.vercel.app](https://bloodradar-tau.vercel.app).

| Phase | Implementation and evidence |
| --- | --- |
| 01–04 | Architecture, UI, Supabase integration and connectivity. Live statistics available. |
| 05–07 | Login, registration, emergency posting, stages, deadlines and automation. Standalone donor submission, explicit map pin and repeat login verified in a browser. |
| 08–09 | Single and multi-place locking, withdrawal, cancellation, report, confirmation and cooldown. Local races and earlier hosted workflows passed. |
| 10–11 | Private inbox and audited admin actions. Browser verification covered read actions, flags, suspension, login denial and restoration. Temporary admin removed. |
| 12 | Access checks, server-controlled roles, redirect checks, privacy review and rolling 30-search limit. Live search returned HTTP 429 on search 31 and recovered. |
| 13–14 | Production release via GitHub main and Vercel, reproducible local regression suite, operating instructions and handover. |

## Final audit findings

The previously deployed map fix was 2ff9b3e. At the audit snapshot, production had five profiles including two preserved test profiles, three donors, no live requests or slots and no active admins. Demo mode was off. The hour ending at 16:10 UTC included 60 successful cron runs, 60 completed worker runs and zero worker failures. Ten test audit entries were retained from earlier exercises. These are observations, not permanent expectations.

Corrected stale setup instructions, missing maintenance command targets, false expectations of anonymous private-table access, missing local database prerequisites and misleading single-donor copy. Donors can pause and resume new alerts. The database continues to reject enabling availability during cooldown. The cooldown component shows Dhaka time and does not imply hospital clearance. No production schema or schedule change was needed for these corrections.

## Recovery and email readiness, 20 December 2026

A fresh custom-format logical backup of public, internal, auth and storage was protected with Windows CurrentUser DPAPI outside the repository. Keep access to the original Windows profile. Verify the adjacent SHA-256 checksum before decryption. Stream the archive through pg_restore into a disposable network-disabled database with PostGIS and prerequisite roles. The transactional rehearsal restored 56 tables, five users, five profiles, three donors, 4,265 scheduler log entries and zero profiles missing Auth users. The temporary database was removed. Ownership and grants were omitted during rehearsal. This does not test hosted roles, cron installation, provider settings, external storage objects or disaster recovery on another machine.

New confirmations target the production login page. Signed-in donors can finish onboarding without entering a password again. No location or medical draft is stored before sign-in. Keep automatic confirmation until custom SMTP can deliver to public recipients. Verify delivery to a non-team mailbox and reject sign-in before confirmation when switching the provider setting. Existing automatically confirmed addresses still need separate proof.

## Historical notes from 20 December

- Verify the designated owner through a separate trusted channel before provisioning. Keep owner contact details and account state out of Git.
- The public search uses approximate distances, ephemeral references and an IP quota. Sparse results can still indicate approximate areas. People behind one gateway share a quota. In-app notices do not provide SMS or email delivery.
- Existing signups have used automatic email confirmation. Do not treat a signup email as proof of identity. Verify the provider configuration before changing that policy.
- Verification covers functional and access requirements, not a third-party security assessment or clinical validation. No claim of uninterrupted future scheduler operation is implied.

See [handover](../HANDOVER.md) for the release process and recovery boundaries.

## Member profiles

Donor and requester dashboards link to /dashboard/profile. Only the authenticated owner can update their name and mobile using the existing profiles policy. No schema change. Test with two isolated accounts, reload each after saving, verify the other stays unchanged and remove both fixtures. Local tests, lint, build and disposable SQL suite passed.
