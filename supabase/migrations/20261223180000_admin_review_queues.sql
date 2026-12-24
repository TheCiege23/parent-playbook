-- An administrator can see what the two review queues are there to review.
--
-- "Camps & clinics" (js/camps.js) and "Team Connect safety" (js/screen-coach.js) are where an administrator decides
-- about something another account wrote. Row-level security let the administrator change those rows and not read them:
--   - public.camps could be read when a listing was approved (camps_select_approved) or one's own (camps_select_own).
--     A listing anyone else submitted never appeared in the queue. PostgreSQL applies the read policies to an UPDATE
--     with a WHERE clause as well, so camps_update_admin by itself could not approve or reject that listing either;
--   - public.coach_updates could be read by the child's family and its connected coaches (cu_select). A message the
--     automatic check had flagged was missing from the queue, its flag could not be cleared, and a message a parent
--     had reported was shown as "Original message no longer available."
-- public.coach_update_reports was checked and needs nothing: cur_select already admits an administrator.
-- Found in the audit of 2026-12-23, and reproduced by tests/db cases AH01, AH02, AH06 and AH07 before this migration.
--
-- An administrator does not become able to read every message between coaches and families. The new policy covers a
-- message only while it is one of the two things the queue holds: flagged by the automatic check, or reported. That
-- includes messages already dealt with, because an UPDATE that hid its own row would be refused.

-- ---------------------------------------------------------------------------------------------
-- Camps and clinics.
create policy camps_select_admin on public.camps
  for select to authenticated
  using ((select private.is_admin()));

-- ---------------------------------------------------------------------------------------------
-- Team Connect messages.

-- Whether anyone has reported this message. The policy below asks this function instead of reading the reports itself.
-- cur_insert, on the reports, reads coach_updates, so with a direct read the two tables' policies would be one edit away
-- from calling each other in a circle: writing auth.uid() in cur_select as (select auth.uid()), the usual advice for
-- speed, would make every new report fail with "infinite recursion detected in policy". Both were tried. Only an
-- administrator gets an answer, so a sender cannot use this to learn that a message of theirs was reported.
create or replace function private.coach_update_is_reported(target uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.is_admin()
     and exists (select 1 from public.coach_update_reports r where r.update_id = target);
$$;
revoke all on function private.coach_update_is_reported(uuid) from public;
grant execute on function private.coach_update_is_reported(uuid) to authenticated;

create policy cu_select_admin_review on public.coach_updates
  for select to authenticated
  using ((select private.is_admin()) and (auto_flagged or private.coach_update_is_reported(id)));

-- A message starts unreviewed. The queue lists flagged messages that are not admin_reviewed yet, and cu_insert checks who
-- is writing and about which child, not that column. So a coach talking to the database directly could send a message
-- with admin_reviewed already true: the automatic check still flagged it, and no administrator was ever shown it. This is
-- restrictive, which means it is asked for as well as cu_insert and not instead of it. Reproduced by tests/db case AH17.
-- To look for any that were sent like that before this was applied, when no administrator could have cleared a flag:
--   select id, created_at from public.coach_updates where auto_flagged and admin_reviewed;
create policy cu_insert_unreviewed on public.coach_updates
  as restrictive for insert
  with check (not admin_reviewed);

-- Which child a message is about and who sent it. The queue prints both above the message, and an administrator can
-- read neither public.athletes nor public.guardians for another household, so every card said "Unknown athlete, from
-- Unknown sender". This returns those two names and nothing else about either person, for messages in the queue only.
-- The email support gets about a report already carries the same two names (supabase/functions/notify-report).
create or replace function public.coach_update_review_names(update_ids uuid[])
returns table(update_id uuid, athlete_name text, sender_name text)
language sql stable security definer set search_path = '' as $$
  select u.id, a.first_name, g.display_name
  from public.coach_updates u
  join public.athletes a on a.id = u.athlete_id
  left join public.guardians g on g.id = u.sender_id
  where (select private.is_admin())
    and u.id = any (update_ids)
    and (u.auto_flagged or private.coach_update_is_reported(u.id));
$$;
revoke all on function public.coach_update_review_names(uuid[]) from public, anon;
grant execute on function public.coach_update_review_names(uuid[]) to authenticated;
