# Phase 10 notifications and automation

Apply 20261220000002_phase10_inbox.sql once after Phase 09. Run the Phase 08 local harness for all three regression suites. Never source the fixture scripts on a shared database.

The in-app inbox combines existing emergency notifications with transaction-triggered events. Requesters see commitments, withdrawals, full capacity, search expansions, reports, completion, cancellation and expiry. Donors see existing emergency and closure alerts plus confirmation. No new scheduler, external delivery or credentials are required.

Each new event is keyed by recipient, request, kind and source. Only active owners can read their feed and mark their displayed IDs read. The client uses fixed labels and a short request reference. The feed returns up to 30 items with unread first and an overall unread count. Marking displayed items leaves newer arrivals untouched. Visible dashboards refresh every 20 seconds with backoff. The existing Phase 08 lifecycle also retires and restores actionable alerts.

Legacy notifications retain their original data. Historical Phase 08 and 09 events are not backfilled.
