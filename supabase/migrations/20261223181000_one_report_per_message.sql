-- One report per account for each coach message.
--
-- Nothing stopped an account from reporting the same message again and again. Each report is a row an administrator has
-- to close by hand, and since 20261007120000 each one also emails support, so a single account could fill both. Found
-- in the audit of 2026-12-23; tests/db AI01 stored the second report before this migration.
--
-- The rule is a unique index rather than a limit per day, because the client may send created_at and could step around
-- any rule that reads the clock. It covers (update_id, reported_by), in that order, so it also answers "has anyone
-- reported this message?" for the review queue, which had no index to use. Different accounts can still report the same
-- message, and one account can still report different messages. A report whose author has deleted their account keeps
-- its row with reported_by null, and a unique index allows any number of those.
--
-- Repeats that are already stored would stop the index from being built. The earliest of each set stays as it is. The
-- later ones keep their reason, their status and their place in the queue, so nothing a parent wrote is lost, and only
-- let go of the reporter, as a report does when its author's account is deleted. If another repeat arrives between the
-- two statements, the index refuses to be built, the migration is undone as a whole, and it can be run again.

with ordered as (
  select id, row_number() over (partition by update_id, reported_by order by created_at, id) as place
  from public.coach_update_reports
  where reported_by is not null
)
update public.coach_update_reports r
   set reported_by = null
  from ordered
 where ordered.id = r.id and ordered.place > 1;

create unique index coach_update_reports_once_each
  on public.coach_update_reports (update_id, reported_by);
