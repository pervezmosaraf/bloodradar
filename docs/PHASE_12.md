# Phase 12 security and workflow checks

Use the isolated Phase 08 harness for database regression through Phase 12. Apply 20261220000004_phase12_search_limit.sql once after Phase 11. No new scheduled job is needed.

The client accepts only active database roles at sign-in and in navigation. The server and database remain authoritative. The directory calls search_donors via POST. The search wrapper shares one rolling 60-second window across roles per address, with 30 successful searches allowed. HTTP 429 means retry after a minute. The gateway must provide the client address first in X-Forwarded-For as documented by Supabase. Requests with no usable address fail closed. Shared networks share the quota. Distributed callers can still use multiple addresses. The limiter stores keyed address digests and timestamps. Later searches remove up to eight stale buckets per call. Neither emergency matching nor the scheduler calls this public wrapper.

The directory still provides approximate distance bands and temporary identifiers. Sparse results may reveal approximate areas. The rate limit reduces repeated queries without guaranteeing anonymity.

Release checks covered private table RLS, anonymous permissions, redirects, dependency audit, repository history, static assets and production headers. Browser exercises used disposable accounts and a synthetic request. The donor profile was prepared separately from the public registration form. Registration, sign-out, sign-in, broadcasting, reading notifications, acceptance, reporting, confirmation, cooldown display, request review, filtering, account suspension, login denial, reactivation and audit records were checked. Six test audit records were retained. No permanent administrator was provisioned.
