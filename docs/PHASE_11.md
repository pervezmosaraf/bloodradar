# Phase 11 administration

Apply 20261220000003_phase11_admin.sql after Phase 10. Run the temporary PostgreSQL harness described in PHASE_08.md. The admin route is /dashboard/admin. No admin is provisioned by the migration. Provisioning remains a separate owner decision.

Both the dashboard and actions check the active database role. The overview uses a session-bound RPC, scopes records by test status, displays short references and omits contact, location, patient and clinical fields. Filter by a request or profile ID prefix. The scheduler card shows the latest recorded worker outcome and timestamp, not a guarantee of future runs.

Review clears a flag. Neither review nor flag changes matching or deadlines. Suspension pauses application access without deleting the Auth account or revoking its token. Private table policies reject suspended sessions. Open requester work, live donor slots and unconfirmed reports block suspension. Only suspensions made here can be reversed here. Admin accounts cannot be targeted. Role assignment, account deletion and scheduler changes are outside this console.

Successful changes append a reason code and actor to admin_logs in the same transaction. Test audit records are retained separately from the production view. Deleting a temporary admin clears the actor foreign key. No patient or contact data is copied to the log.
