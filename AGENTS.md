# BloodRadar engineering instructions

Read HANDOVER.md and docs/CURRENT_PROJECT_STATE.md before changing the application. Check the current branch, remote and deployment. Preserve concurrent edits. Speak to the owner in Bangla and write project documentation in English.

- The production Vercel project is bloodradar. Pushing main starts deployment. Verify the Git SHA, Ready status and public alias together. Do not reconnect bloodradar92.
- Use isolated Supabase projects for development. Never run seed data, historical fixture runners, migration resets, manual worker invocations or schedule replacements against production. Preserve the two Phase 05 fixtures, scheduler history and audit trail.
- Ask for separate owner authorization for production releases, hosted schema or schedule changes, destructive operations, secret rotation, paid changes or persistent admin provisioning unless already granted for the specific action.
- Never print or commit credentials, contact details, precise donor locations or clinical data. Never use auth metadata as authority. Enforce permissions in both application and database.
- Prefer read-only aggregate checks. Verify the scheduler via cron.job, cron.job_run_details and public.scheduler_logs. Never claim cron health from API success alone.
- Use forward SQL migrations. Do not modify applied SQL. The test baseline is private-data-free test input for disposable clusters only.
- Run npm test, npm run lint, npm run build and the isolated database suite. Keep Next and its Windows WASM fallback aligned. Preserve the responsive dark interface.
- Update handover and the project state after major changes. Record decisions, evidence, remaining risk and cleanup without secrets.
