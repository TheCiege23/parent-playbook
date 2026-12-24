-- What the owner of a roster is given about the athletes on it.
--
-- ath_select_org (20260908174609) lets whoever runs a roster read public.athletes for each athlete on it, and row-level
-- security gives out whole rows. So a club was handed the child's household id, nickname, dominant hand, photo path and
-- the account that added them, and both parents' own heights, which a parent types in for the growth prediction. The
-- join screens tell that parent the roster owner "sees name, age, sport, stats and measurements only". Found in the
-- audit of 2026-12-23.
--
-- No roster screen uses any of those. What the screens use is the first name (js/org.js, js/org-composition.js), the
-- date of birth, which is shown as an age (js/org.js), and the date of birth with the sex at birth for the "Growth
-- timing context" card on one athlete's page of the organization dashboard (js/org-insights.js). This function returns
-- those three and the id, for the athletes on one roster now, to the account that created the roster and nobody else.
--
-- A date of birth is still more than an age, and the sex at birth is not something the join screens mention. Taking
-- them away would remove that card, so it is a product decision and is not made here.
--
-- This file only adds the function, so it can be applied before or after the app that calls it: where the function is
-- missing, the app reads the table as it did. 20261223184000_close_roster_whole_row_reads.sql is the half that closes the table.

create or replace function public.roster_athletes(target_team uuid)
returns table(id uuid, first_name text, birthdate date, sex_at_birth text)
language sql stable security definer set search_path = '' as $$
  select a.id, a.first_name, a.birthdate, a.sex_at_birth::text
  from public.athletes a
  where (select private.is_admin_of_team(target_team))
    and exists (select 1 from public.team_memberships m where m.team_id = target_team and m.athlete_id = a.id);
$$;
revoke all on function public.roster_athletes(uuid) from public, anon;
grant execute on function public.roster_athletes(uuid) to authenticated;
