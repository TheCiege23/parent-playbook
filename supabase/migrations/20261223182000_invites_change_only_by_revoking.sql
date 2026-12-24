-- A signed-in account can revoke an invitation, and change nothing else about it.
--
-- ainv_update (20260730143035) asks one question, private.can_edit_athlete(athlete_id), and the table's grant covers
-- every column. So anyone who could edit a child could rewrite any invitation to that child:
--   - clear code_hash. accept_invite() reads a null there as "this invitation needs no code". lock_unissued_invite()
--     (20260926190000) makes sure a new invitation cannot be created that way, and an update went around it;
--   - clear revoked_at or accepted_at, or move expires_at, so that an invitation the other parent had revoked, that
--     somebody had already used, or that had run out, let another person in;
--   - replace token with one of their own choosing, or put another account in created_by, which accepting the invitation
--     then records as the person who granted the access.
-- Found in the audit of 2026-12-23, and reproduced by tests/db AK01 to AK04 before this migration.
--
-- Nothing legitimate needs any of it. Every writer was checked:
--   - js/sheets.js updates revoked_at, twice: when a parent revokes an invitation, and when a code could not be issued
--     for one it had just created. No other client code updates this table;
--   - public.issue_invite_code() and public.accept_invite() write the code, the attempts and the acceptance. Both are
--     SECURITY DEFINER, owned by the table's owner, so neither the grant nor the policy binds them;
--   - supabase/functions/send-invite-sms sets sent_via, and supabase/functions/delete-account hands on or clears
--     created_by and accepted_by. Both use the service role, whose grant is left alone.
--
-- So the grant is reduced to the one column, and the policy to the one change: a live invitation becomes a revoked one.
-- A revoked invitation cannot be touched again, which also fixes the time it was revoked. Reading, creating and
-- deleting invitations are unchanged.

revoke update on public.athlete_invites from anon, authenticated;
grant update (revoked_at) on public.athlete_invites to authenticated;

alter policy ainv_update on public.athlete_invites
  using (private.can_edit_athlete(athlete_id) and revoked_at is null)
  with check (private.can_edit_athlete(athlete_id) and revoked_at is not null);
