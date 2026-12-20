# Phase 09 confirmation

Apply 20261220000001_phase9_confirmation.sql once after Phase 08. Run the Phase 08 local harness to run both suites.

An accepted donor with a current slot reports one donation before closure or deadline. A report cannot be withdrawn. Only the owning requester can confirm it. A prior report remains confirmable after cancellation or expiry to retain an accurate donation record. Cancelled or expired requests stay closed.

Confirmation records one unit at the report time, sets the last donation date in Dhaka time, pauses availability and starts the configured cooldown from confirmation. A locked request completes after one confirmation in single mode or units_needed confirmations otherwise. This is a volunteer count, not a clinical measurement of blood supplied. Duplicate confirmations have no additional effect.

The dashboard shows the participants their own reports. Only donors see their cooldown. History and cooldown changes are atomic with confirmation. No scheduler changes are required.
