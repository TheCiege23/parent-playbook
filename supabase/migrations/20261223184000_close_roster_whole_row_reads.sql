-- The owner of a roster stops reading public.athletes itself.
--
-- APPLY THIS LAST, once the release whose js/org.js calls public.roster_athletes() is live. A copy of the app from
-- before that release reads the table, and with this applied it would show a roster with no athletes on it. Nothing is
-- lost if that happens: the roster fills again when the app is reloaded or updated.
--
-- 20261223183000_roster_athletes.sql says what was given out and why. Dropping this policy is what stops it. It also
-- stops js/auth.js from being sent every child on the caller's rosters at sign-in, which it asked for only because it
-- asks for every athlete it may read, and then set aside.
--
-- Everything else a roster shows is unchanged: sports (asp_select_org), measurements (meas_select_org), which coaches
-- are connected (aa_select_org) and the memberships themselves (tm_select_org_admin). private.can_org_view_athlete()
-- stays, because those policies use it. A roster owner who is also in the child's family, or is its invited coach,
-- still reads the child through ath_select or ath_select_coach.

drop policy ath_select_org on public.athletes;
