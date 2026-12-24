// send-invite — the only growth mechanism the product has.
//
// Sharing was removed (CHANGES-2026-08-13), so an invite IS the distribution. Until this function a parent
// generated a link and copied it into a text message by hand; anyone who wanted to invite a grandparent had to
// be the kind of person who does that.
//
// The logic lives here, apart from the Deno entry point, so it runs under Node's test runner
// (tests/send-invite-function.test.cjs). What makes it safe to expose:
//
//   - it verifies the CALLER can edit the athlete (owner or co-parent), not merely that they are signed in,
//     using the caller's own client so row-level security applies;
//   - it never takes an address from the request body: the recipient is whatever is stored on the invite row,
//     which only an editor could have set;
//   - a failed send is reported, never swallowed, because a silent failure looks exactly like a delivered email;
//   - database and runtime error text is not echoed to the caller;
//   - it is not a free mailer: a caller, a recipient and an invite each have a send limit, and a stored name that
//     carries a link is left out of the subject and body. Those rules are shared with the text message and live in
//     ../_shared/invite-guard.mjs.
//
// An invite with a code carries it, as the text message does: the recipient is asked for six digits "from the
// email", and until 2026-09-16 the email had none. The code is the one thing taken from the body, and it is sent
// only if it matches the hash issue_invite_code() stored, and only into a template with a place for it.

export const CORS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
});

export const ROLE_LABEL = Object.freeze({
  family_view: 'family view — they can see games, photos and the week, but cannot change anything',
  co_parent: 'co-parent access — they can log games and mark sessions done, but not change your account',
  coach: 'Team Connect access — athlete stats and training updates only',
});

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

import { callerCanEditAthlete } from '../_shared/invite-access.mjs';
import { inviteCodeMatches } from '../_shared/invite-code.mjs';
import { bareAddress, claimInviteSend, cleanName, mailboxOf, LIMITS } from '../_shared/invite-guard.mjs';

// What the caller is told when a send limit is reached. The app shows it inside "Couldn't send automatically (…)".
const LIMIT_MESSAGE = Object.freeze({
  caller: `You have reached the limit of ${LIMITS.caller} invite emails in 24 hours.`,
  recipient: 'This address has had as many invite emails as we send to one address in 24 hours.',
  invite: `This invite has reached the limit of ${LIMITS.invite} emails.`,
});

// The code as the email shows it. Built here rather than in the template so that the template the site serves and
// the function deployed can change in either order: an older function fills this with nothing, and an older
// template has no {{code_block}}, which this function refuses to send into.
export function codeBlockHtml(code) {
  return '<div style="height:18px;line-height:18px;font-size:18px;">&nbsp;</div>'
    + '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;background-color:#FFFFFF;border:1px solid #E4DED2;border-radius:14px;"><tr><td style="padding:16px 20px;">'
    + '<div style="font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:16px;font-weight:bold;color:#A34E30;letter-spacing:1.3px;text-transform:uppercase;mso-line-height-rule:exactly;">Your code</div>'
    + `<div style="font-family:'Courier New',Courier,monospace;font-size:30px;line-height:40px;font-weight:bold;color:#111A15;letter-spacing:6px;mso-line-height-rule:exactly;">${escapeHtml(code)}</div>`
    + '<div style="font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:20px;color:#6C6A63;mso-line-height-rule:exactly;">You\'ll be asked for it after you open the link.</div>'
    + '</td></tr></table>';
}

export function createSendInviteHandler({ callerClient, db, fetch: fetchImpl = globalThis.fetch, env = {}, now = () => new Date(), log = (...args) => console.error(...args) } = {}) {
  if (typeof callerClient !== 'function' || !db || typeof fetchImpl !== 'function') throw new TypeError('createSendInviteHandler needs callerClient, db and fetch');
  const siteUrl = env.SITE_URL || 'https://playbookbp.com';

  // The template is fetched from the site rather than bundled: it is HTML whose whole purpose is to be mailed,
  // so there is nothing to protect, and the email is edited by redeploying the site, not this function.
  const templateUrl = siteUrl + '/emails/invite.html';
  let templateCache = null;
  async function loadTemplate() {
    if (templateCache) return templateCache;
    const response = await fetchImpl(templateUrl, { redirect: 'follow' });
    if (!response.ok) throw new Error('template fetch failed: ' + response.status);
    const text = await response.text();
    if (!/{{invite_url}}/.test(text)) throw new Error('template has no {{invite_url}}');
    templateCache = text;
    return text;
  }

  return async function handle(req) {
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    try {
      const auth = req.headers.get('Authorization') || '';
      if (!auth) return json({ error: 'unauthorized' }, 401);
      const caller = callerClient(auth);
      const { data: { user } } = await caller.auth.getUser();
      if (!user) return json({ error: 'unauthorized' }, 401);

      const body = await req.json().catch(() => ({}));
      const inviteId = body?.invite_id;
      if (!inviteId) return json({ error: 'invite_id required' }, 400);

      const { data: invite, error: inviteError } = await db.from('athlete_invites')
        .select('id, athlete_id, role, scope, token, invited_email, created_by, expires_at, accepted_at, revoked_at, code_hash')
        .eq('id', inviteId).maybeSingle();
      if (inviteError) return json({ error: 'internal_error' }, 500);
      if (!invite) return json({ error: 'not_found' }, 404);
      if (invite.revoked_at || invite.accepted_at) return json({ error: 'invite is no longer active' }, 409);
      if (!invite.invited_email) return json({ error: 'no_email', message: 'This invite has no email address on it.' }, 400);

      // The read above used the service role and bypassed row-level security. Without this gate any signed-in
      // user could mail any invite to its recipient.
      if (!(await callerCanEditAthlete(caller, invite.athlete_id, user.id))) return json({ error: 'forbidden' }, 403);

      // The one form of the address that is counted and sent to. See bareAddress().
      const to = bareAddress(invite.invited_email);
      if (!to) return json({ error: 'unsupported_address', message: 'That is not an email address we can send to.' }, 400);

      // Checked after the gate above, so only an editor learns whether a code fits. An invite issued before codes
      // existed has no hash, asks its recipient for nothing, and is mailed without one.
      const code = invite.code_hash ? String(body?.code ?? '').trim() : null;
      if (code !== null) {
        if (!/^\d{6}$/.test(code)) return json({ error: 'code_required', message: 'This invite has a confirmation code, and the email must carry it. None was supplied.' }, 400);
        if (!(await inviteCodeMatches(code, invite.token, invite.code_hash))) {
          return json({ error: 'code_mismatch', message: 'That is not the code issued for this invite, so the email was not sent.' }, 400);
        }
      }

      const key = env.RESEND_API_KEY;
      if (!key) {
        // Which secret is missing is for whoever runs the project, not for the parent holding the phone, so it goes
        // to the log, as send-invite-sms does. The app shows this message beside its own "copy the link" fallback;
        // it keeps the code so a screenshot still says what to look for.
        log('send-invite: not configured. Missing RESEND_API_KEY. This is an EDGE FUNCTION secret on the Supabase '
          + 'project; setting it on the web host does nothing, because this code does not run there.');
        return json({ error: 'email_not_configured',
          message: 'Email is not set up yet: email_not_configured. The link itself still works. Copy it instead.' }, 503);
      }

      const [{ data: athlete }, { data: guardian }] = await Promise.all([
        db.from('athletes').select('first_name, birthdate, family_id').eq('id', invite.athlete_id).maybeSingle(),
        db.from('guardians').select('display_name').eq('id', invite.created_by).maybeSingle(),
      ]);
      const { data: primarySport } = await db.from('athlete_sports')
        .select('sport_key').eq('athlete_id', invite.athlete_id).eq('is_primary', true).maybeSingle();
      const sport = primarySport ? (await db.from('sports').select('name').eq('key', primarySport.sport_key).maybeSingle()).data : null;

      const age = athlete?.birthdate ? Math.floor((now().getTime() - new Date(athlete.birthdate).getTime()) / 31557600000) : null;
      // An account with no display name has nobody to name. A stand-in such as "A parent" cut to its first word read
      // "A invited you…", so such an invite says "You're invited" instead.
      // Both names are free text their owner typed, and they go into the subject and body of mail sent from our
      // domain. cleanName() returns nothing for one that carries a link or a phone number, and the same neutral
      // wording takes over. Escaping, further down, is a separate matter: it keeps a name from being markup.
      const inviterFull = cleanName(guardian?.display_name);
      const inviterFirst = inviterFull.split(' ')[0];
      const inviteUrl = siteUrl + '/?invite=' + encodeURIComponent(invite.token);
      const expires = new Date(invite.expires_at).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
      const familyWide = invite.scope === 'family' && invite.role !== 'coach';
      let childCount = 1;
      if (familyWide && athlete?.family_id) {
        const { count } = await db.from('athletes').select('id', { count: 'exact', head: true }).eq('family_id', athlete.family_id);
        childCount = Math.max(1, count || 1);
      }
      const athleteFirst = cleanName(athlete?.first_name) || 'their athlete';
      const athleteDetails = [age != null ? `${age} years old` : '', sport?.name ? `plays ${sport.name}` : ''].filter(Boolean).join(' and ');
      const inviteHeadline = familyWide
        ? (inviterFirst ? `${inviterFirst} wants you to follow the family's sports journey.` : "You're invited to follow the family's sports journey.")
        : (inviterFirst ? `${inviterFirst} wants you to follow ${athleteFirst}'s season.` : `You're invited to follow ${athleteFirst}'s season.`);
      const inviteIntro = familyWide
        ? `This one invite includes ${childCount === 1 ? 'the child' : `all ${childCount} children`} in the household — their games, milestones, photos and weekly plans. Nothing here is public.`
        : `Parent Playbook is where the family keeps ${athleteFirst}'s games, milestones, photos and weekly plan.${athleteDetails ? ` ${athleteFirst} is ${athleteDetails}.` : ''} Nothing here is public.`;

      const vars = {
        athlete_first: escapeHtml(athleteFirst),
        athlete_age: age != null ? String(age) : '',
        sport: escapeHtml(sport?.name || ''),
        // "the sender" reads correctly where the template uses a name mid-sentence.
        inviter_first: escapeHtml(inviterFirst || 'the sender'),
        inviter_full: escapeHtml(inviterFull || 'the sender'),
        sent_by_line: escapeHtml(inviterFull ? `Sent by ${inviterFull} through Parent Playbook.` : 'Sent through Parent Playbook.'),
        code_block: code ? codeBlockHtml(code) : '',
        role_label: escapeHtml(ROLE_LABEL[invite.role] || ROLE_LABEL.family_view),
        invite_headline: escapeHtml(inviteHeadline),
        invite_intro: escapeHtml(inviteIntro),
        access_first: escapeHtml(familyWide ? 'Games, photos and milestones for every child'
          : (invite.role === 'coach' ? 'Age, sport, position and current stats' : 'Games, photos and milestones')),
        access_second: escapeHtml(familyWide ? 'Each child\'s weekly plan and progress'
          : (invite.role === 'coach' ? 'Growth, scan measurements and training updates' : `${athleteFirst}'s weekly plan and progress`)),
        access_limit: escapeHtml(invite.role === 'coach' ? 'No full Journey or weekly plan. Selected highlights and Story contributions require separate parent permission.'
          : (invite.role === 'co_parent' ? 'No billing or account changes' : 'No editing or account changes')),
        invite_url: inviteUrl, // built here from the stored token; escaping would break the href
        expires_human: escapeHtml(expires),
      };
      const template = await loadTemplate();
      // Never mail a code-bearing invite through a template that would drop the code: the recipient would be asked
      // for six digits the email does not contain. The app falls back to the copyable message, which has them.
      if (code && !/{{code_block}}/.test(template)) {
        return json({ error: 'template_outdated', message: 'The email template on the site has no place for the code, so the email was not sent.' }, 500);
      }
      const html = template.replace(/\{\{(\w+)\}\}/g, (_match, name) => vars[name] ?? '');
      // Subjects are plain text, not HTML, and carry the same names.
      const subject = familyWide
        ? (inviterFirst ? `${inviterFirst} invited you to Parent Playbook for the whole family` : "You're invited to Parent Playbook for the whole family")
        : (inviterFirst ? `${inviterFirst} wants you to follow ${athleteFirst}'s season` : `You're invited to follow ${athleteFirst}'s season`);
      const from = env.INVITE_FROM || 'Parent Playbook <hello@send.playbookbp.com>';

      // The last thing before the gateway, so nothing above can use up an allowance without an email being tried.
      // From here on the send is counted, whatever the gateway answers.
      const claim = await claimInviteSend({ db, channel: 'email', secret: key, userId: user.id, inviteId: invite.id, destination: mailboxOf(to), now, log });
      if (!claim.ok) {
        return claim.limit
          ? json({ error: 'rate_limited', limit: claim.limit, message: LIMIT_MESSAGE[claim.limit] }, 429)
          : json({ error: 'limit_unavailable', message: 'The sending limit could not be checked just now, so the email was not sent.' }, 503);
      }

      const response = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [to], subject, html, reply_to: 'support@playbookbp.com' }),
      });
      const out = await response.json().catch(() => ({}));
      // Never swallow this. A silent failure looks identical to a delivered email, and the parent sits waiting
      // for a grandparent who never got anything.
      if (!response.ok) return json({ error: 'send_failed', status: response.status }, 502);
      return json({ ok: true, id: out?.id ?? null, to });
    } catch {
      return json({ error: 'internal_error' }, 500);
    }
  };
}
