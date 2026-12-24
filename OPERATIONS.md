# Operations runbook

For whoever operates the production Parent Playbook deployment: the site on Railway at playbookbp.com
and the ParentPlaybook Supabase project. Written 2026-09-13.

Every procedure says whether it has ever been carried out. A step marked **never executed** is a plan
that has been tested only as far as the section says, not a practised routine. `tests/operations-runbook.test.cjs`
fails if a path named here stops existing, if a scheduled job is missing from this page, or if the monitor
schedule stated here stops matching the workflow.

## What runs without anyone

| What | Where | Schedule | Carried out? |
| --- | --- | --- | --- |
| Continuous integration | `.github/workflows/ci.yml` runs the JavaScript suite and `tests/db/run.cjs` on GitHub's Ubuntu runners. Since 2026-12-23 it also builds the site's container from `Dockerfile`, validates the `Caddyfile` inside it, starts it, runs `tools/deployment-smoke.cjs` against it and looks for the security headers | Every pull request and every push to `main` | Added 2026-09-13; its first run was on its own pull request. The container job was written on a machine without Docker and has not run yet: its first run is on the pull request that adds it |
| Production smoke check | `.github/workflows/production-monitor.yml` runs `tools/deployment-smoke.cjs` against playbookbp.com, then asks the sign-in and data backend whether it answers (`--backend`, added 2026-12-23) | `17 */6 * * *` (every six hours, at 17 minutes past) and on demand | Merged 2026-09-13; its first scheduled run, at 18:28 UTC that day, succeeded |
| Retention sweeps | `cron.job` in the live project | `biometric-retention` 03:20 UTC, `company-body-assessment-retention` 03:35, `company-reference-assessment-retention` 03:40, `company-composition-result-retention` 03:50, `external-composition-retention` 03:55 | All five observed succeeding. By 2026-09-13 each had run at least once; `external-composition-retention` first ran at 03:55 UTC that day |
| Report files behind due composition records | `cron.job` in the live project, calling the `composition-report-retention` edge function through `net.http_post` | `external-composition-report-retention` 03:45 UTC, before `external-composition-retention` | **Not yet running.** Added by migration `20260915200000`, which also needs the function deployed. The SQL sweep cannot remove a stored report (Supabase refuses a DELETE on `storage.objects` from SQL), so it leaves such a record; this job removes the file through the Storage API and runs the sweep again. A failure leaves the record past its date, which the posture check's `nothing_retained_past_its_retention_date` reports |
| Notification pushes | `cron.job` in the live project | `weekly-plan-push` (Sundays 22:00 UTC), `gameday-push` (nightly 23:00), `daily-nudge` (daily 20:12) and `measure-nudge` (Sundays 14:14; `notify-measure` sends only in the first week of the month), which call edge functions through `net.http_post` | Running in production; they message real families. `daily-nudge` and `measure-nudge` existed only in the live project until migration `20260913140500`. Until that migration is applied, the live `measure-nudge` still runs `14 14 1-7 * 0` |
| Report alerts to support | Trigger `coach_update_reports_alert_support` and `cron.job` `report-alert-sweep` (every 15 minutes), both calling `notify-report` | Emails support@playbookbp.com about each parent report of a coach's message, once, stamped in `coach_update_reports.support_alerted_at`; App Review was told every report is reviewed within 24 hours. A row still unstamped after 15 minutes means Resend refused it: check `RESEND_API_KEY` and the function's logs | Added by migration `20261007120000`, which also needs `notify-report` deployed |

Nothing else is scheduled. The database posture check, restore drills and key rotation are manual.

## When the production monitor fails

1. Open the failed run. The smoke check prints one JSON row per path, with the status it received.
2. If the only failures are version checks such as `/sw.js`, and something merged to `main` within the last few
   minutes, Railway may still be building. Re-run the workflow before treating it as an outage.
3. If a path marked `not-public` answered 200, a private file is being served. Treat it as a suspected
   exposure (below), and check the `COPY` allowlist in `Dockerfile`.
4. If a required page fails, check the Railway deployment. If the newest deployment is broken, redeploy the
   previous successful one from the Railway dashboard, then run the smoke check again:
   `node tools/deployment-smoke.cjs https://playbookbp.com/`.
5. If the step "Sign-in and data backend answers" failed, the pages load but nobody can sign in or read their
   data. The step prints the backend host it asked and what came back. No answer at all (`ENOTFOUND`) is what a
   paused Supabase project looks like: open the project in the Supabase dashboard and restore it, wait for it
   to report healthy, then run `node tools/deployment-smoke.cjs https://playbookbp.com/ --backend`. This step was
   added after the project sat paused in December 2026 while the page check stayed green.

## Database posture

Read-only, and it reads no row content. Supply the connection through `PG*` environment variables rather than
a URL on the command line.

```sh
psql -X -A -t -q -v ON_ERROR_STOP=1 -f tests/db/posture.sql > posture-snapshot.json
node tools/operations-check.cjs --verify posture-snapshot.json
```

Keep dated snapshots beside `tools/ops-evidence/posture-2026-09-10.json`. That one is the only snapshot so far,
and it predates the query counting `external_composition_records` past retention, so capture a new one before
relying on it. When a check fails, `operations-check` prints why it matters. Do not pass `--allow` without
writing down why and until when.

Carried out once, on 2026-09-10. Not scheduled.

## Deletion requests

- **A parent deletes their account** in the app. That calls `delete-account`
  (`supabase/functions/delete-account/handler.mjs`). A sole guardian's household, children's files and trainer
  documents are deleted, then the login. If another guardian shares the household, the children stay and
  ownership and consent pass to that guardian. If the response says the login could not be deleted, the data is
  already gone and the cause is usually a booking, payment or review that references the account. Those are
  financial records: decide with counsel whether they must be kept before removing the login by hand.
- **A parent deletes one child** in the app. That calls `delete-athlete`
  (`supabase/functions/delete-athlete/handler.mjs`), which deletes the row under the parent's own row-level
  security and purges the child's files afterwards. If file removal fails, the row is already gone and the
  response reports zero files removed; remove the folder by hand.
- **An organization deletes a record** from its dashboard, under its administrator's row-level security, or
  through the results API with a `results:delete` key.
- **To confirm a deletion**, look in `access_log` for `company_body_assessment_delete`,
  `company_reference_assessment_delete` or `company_results_api_delete`. Audit entries carry identifiers, never
  the deleted values.
- **Expired records** are removed by the nightly sweeps above.

The deployed functions predate the handler refactor of 2026-09-13. Redeploy both before relying on the tested
versions.

### Rehearsing organization deletion in production

With the owner's authorization:

```sh
supabase db query --linked --file tests/company-deletion-live-rls.sql
```

It saves synthetic records as an organization administrator, proves another account cannot delete them,
deletes them, checks the audit, and rolls everything back. It should print `"ok" : true`. **Never executed
live.** It passes on the disposable cluster, where it is also shown to fail when the refusal is broken.

## Results API keys

The API is defined by `supabase/migrations/20260913120000_company_results_api.sql` and
`supabase/functions/company-results-api/handler.mjs`. **Neither is deployed.**

- **Issue** a key from a signed-in administrator's session, because `create_company_api_key` checks who is
  calling; the SQL editor has no signed-in user. Store the secret in the consuming system's secret store. It is
  shown once.
- **Rotate** by issuing a new key, switching the consumer to it, confirming the old key's `last_used_at` has
  stopped moving, then calling `revoke_company_api_key` on the old one.
- **Expiry** is at most 366 days. Watch `expires_at`.
- **Revoke immediately** on any suspicion. Revocation takes effect on the next request.

## Restore drill

The purpose is to prove that a backup made by the hosting provider comes back as a usable, protected database.
**Never executed.**

1. Restore the backup, or a point-in-time recovery, into a **new** project or database. Never restore over
   production. Check which restore options the Supabase plan provides.
2. **Before the restored copy runs anything, disable its jobs that call edge functions** (`weekly-plan-push`, `gameday-push`, `daily-nudge`, `measure-nudge`, `external-composition-report-retention`, `report-alert-sweep`), and drop the `coach_update_reports_alert_support` trigger.
   A restored copy keeps the schedules, and they would message real families or remove production files.
3. Run the comparison, with owner-role connection strings in the environment:

   ```sh
   PP_RESTORE_SOURCE=postgresql://... PP_RESTORE_TARGET=postgresql://... node tools/restore-drill.cjs
   ```

   Add `--allow-row-drift` when restoring to an earlier moment. The drill compares the schema inventory,
   row-level security, tenant privileges, retention jobs and row counts. It is proven on the disposable cluster
   against a faithful copy and against one with row-level security removed.
4. Keep the JSON result (`--json`) as the drill's evidence.
5. Check by hand what the drill cannot: storage objects (photos and composition reports are not in the
   database), edge functions and their secrets, auth settings, and that the restored project's jobs would fire.
6. Delete the restored project afterwards. It holds a full copy of production data.

## Package signing key

The private key is at `~/.parent-playbook-signing/pp-sdk-signing-key.pem`, outside the repository. Keep an
offline backup.

- **Rotate** with `node tools/sdk-sign.cjs --generate-key --out <a directory outside the repository>`. Commit the
  new `SIGNING-KEY.pub.pem`, which the site serves, then rebuild and re-sign the current package and record the
  new fingerprint.
- **If the private key may be compromised**, rotate it and tell everyone who received a package signed with the
  old key that its signatures can no longer be trusted.

Never executed.

## Deployments

- **The site.** A merge to `main` reaches playbookbp.com through `.github/workflows/deploy.yml`. It runs when CI
  passes on that push, deploys the static site to Railway from `Dockerfile` and `Caddyfile`, and waits for the
  live site to serve the new version. Railway's own build-on-push has been off since 2026-10-24. The workflow
  needs the repository secret `RAILWAY_TOKEN`. Without it the run fails at "Check the deploy token is set" and
  the site stays on the previous version. On 2026-12-23 the secret had not been added and the only run of the
  workflow had failed there, so look at the last `Deploy` run before treating a merge as live.
  Afterwards run `node tools/deployment-smoke.cjs https://playbookbp.com/`. The version it expects is
  `EXPECTED_CACHE` in that file, and it must match `sw.js`.
- **Database migrations and edge functions are not deployed by a merge.** Apply them separately, with the
  owner's authorization. After applying a migration, confirm that its row in
  `supabase_migrations.schema_migrations` carries the same version as its filename. If it does not, a later
  `supabase db push` will try to apply it again.
- **A buyer's SDK host.** Check it with `node tools/sdk-host-smoke.cjs https://their-host/`.

## Suspected exposure

1. Revoke every results API key.
2. Rotate the Supabase service-role and secret keys, and redeploy the edge functions that use them.
3. Capture a posture snapshot, and read `access_log` for the period in question.
4. If the monitor saw a private path served, check the `Dockerfile` allowlist and the deployed files.
5. Whether and whom to notify depends on the data involved and where the people affected live. Involve counsel
   early.

## Never executed, as of 2026-09-13

- A restore of a provider backup or point-in-time recovery, and `tools/restore-drill.cjs` against one.
- `tests/company-deletion-live-rls.sql` against production.
- Deploying the results API, and issuing any key.
- Deploying the refactored `delete-account` and `delete-athlete` handlers.
- Rotating the package signing key.
- A scheduled database posture check.
