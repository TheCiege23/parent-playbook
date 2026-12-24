// invite-guard — what stops the two invite senders from being a free messaging gateway.
//
// send-invite-sms and send-invite (email) each make Parent Playbook send a message, under its own name, to an
// address a signed-in parent chose, with the parent's and the child's names in it. "The caller can edit this
// athlete" says who may send. Until 2026-12-23 nothing said how many, where to, or what the names could say, so one
// account could loop invite rows to text strangers or premium-rate numbers, with a "child" named after a phishing
// link. The rules are here once, for both functions, beside the other invite modules they share:
//
//   1. SEND LIMITS. In any 24 hours a caller gets 10 sends per channel, of which 6 may go to one destination, and
//      nobody can send to a destination that has had 3 from other callers. (Every child has an invite of its own, so
//      a parent with four children and one coach sends that coach four. The limit was 3 whoever sent them, and the
//      fourth child was refused.) An invite row gets 3 in its lifetime. They are counted in public.access_log, not on athlete_invites: a caller may delete their own
//      invite rows and make new ones, and until the migration 20261223182000 is applied may also point one row at a
//      new number each time, while access_log lets a signed-in user insert and nothing else.
//   2. TEXTS GO TO THE UNITED STATES AND CANADA ONLY. The column accepts any country's number, and a text to a
//      premium-rate or far-away number is billed to us.
//   3. A NAME HAS TO READ AS A NAME. A name that carries a link, or a phone number, is left out of the message.

export const WINDOW_MS = 24 * 60 * 60 * 1000;
export const LIMITS = Object.freeze({ caller: 10, toOne: 6, fromOthers: 3, invite: 3 });
export const NAME_MAX = 40;
// What a send is called in access_log.action, per channel. Each channel is counted on its own.
export const SEND_ACTION = Object.freeze({ text: 'invite_sms_send', email: 'invite_email_send' });

// ---------------------------------------------------------------------------------------------- where a text may go

// Area codes inside +1 that are neither the United States nor Canada: Bermuda and the Caribbean members of the same
// numbering plan, which are billed as international and are where "call this number back" fraud has always lived,
// and 900, which is premium-rate. Puerto Rico (787, 939), the US Virgin Islands (340), Guam (671), the Northern
// Marianas (670) and American Samoa (684) are US numbers and stay allowed.
const NOT_US_OR_CANADA = new Set([
  '242', '246', '264', '268', '284', '345', '441', '473', '649', '658', '664', '721', '758', '767', '784',
  '809', '829', '849', '868', '869', '876', '900',
]);

/** +1, then exactly ten digits whose area code starts 2-9 and belongs to the US or Canada. */
export function isUsOrCanadaNumber(phone) {
  return typeof phone === 'string' && /^\+1[2-9]\d{9}$/.test(phone) && !NOT_US_OR_CANADA.has(phone.slice(2, 5));
}

// --------------------------------------------------------------------------------------------- where an email may go

const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?';
const ONE_ADDRESS = new RegExp('^[A-Za-z0-9.!#$%&\'*+/=?^_`{|}~-]{1,64}@' + LABEL + '(?:\\.' + LABEL + ')+$');

/**
 * The address if it is one bare address, or '' for anything else. The column takes any text and the mail gateway takes
 * more than an address: in "Friend 1 <kin@example.com>" the part in front is only a label, and each new label looked like
 * a new recipient to the count below, so one mailbox could be sent the caller's whole allowance. Plain letters only, for
 * the same reason: a mail server reads a full-width or accented domain as the ordinary one it stands for.
 */
export function bareAddress(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length <= 254 && ONE_ADDRESS.test(text) ? text : '';
}

// ------------------------------------------------------------------------------------------ what a name may contain

// Anything a phone or a mail client would turn into something to tap: a scheme, www., a word.tld pair (which also
// covers an email address), or a dotted IP address.
const LINK_LIKE = /http|www\.|:\/\/|[\p{L}\p{N}-]+\.\p{L}{2,}|\d{1,3}(?:\.\d{1,3}){3}/u;
// Seven digits is a phone number, which phones make tappable too. No first name has seven digits in it.
const PHONE_LIKE_DIGITS = 7;

/**
 * A stored name made safe to put in a message that goes out under our name, or '' when it should not be used at
 * all. The caller supplies the neutral wording for '' ("You're invited", "their athlete").
 *
 * Every kind of whitespace becomes one space first, so a line break cannot start a paragraph of its own in the
 * message. Control and invisible formatting characters are then removed: they can reorder text, or hide a link from
 * the check below. The check reads a copy folded to plain lowercase letters and plain full stops, with accents and
 * other combining marks dropped, so a link typed in full-width or look-alike characters is still seen. Only then is
 * the name cut to 40 characters, so a link further along is caught rather than cut off.
 */
export function cleanName(value) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/ {2,}/g, ' ').trim();
  if (!text) return '';
  const folded = text.normalize('NFKC').toLowerCase().replace(/[\u3002\uff0e\uff61]/g, '.').replace(/\p{M}/gu, '');
  if (LINK_LIKE.test(folded)) return '';
  if ((folded.match(/\p{Nd}/gu) || []).length >= PHONE_LIKE_DIGITS) return '';
  return Array.from(text).slice(0, NAME_MAX).join('').trim();
}

// ------------------------------------------------------------------------------------------------- how many sends

/**
 * The mailbox an address delivers to, for counting only. Case does not matter, nor does a "+tag" before the @, and
 * Gmail ignores dots as well; without this, grandma+1@ and grandma+2@ would each start a fresh count for one inbox.
 */
export function mailboxOf(address) {
  const text = String(address ?? '').trim().toLowerCase();
  const at = text.lastIndexOf('@');
  if (at < 1) return text;
  let local = text.slice(0, at).split('+')[0];
  let domain = text.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return local + '@' + domain;
}

const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');

// The destination is stored as a keyed hash, never as the number or address itself. The log outlives the invite, so
// it should not collect other people's phone numbers, and a plain hash of a ten-digit number is undone by trying
// every number. The key is the gateway credential the function already holds, so nobody without it can work out
// the value for a given number; rotating that credential starts the per-destination counts again.
async function destinationKey(secret, channel, destination) {
  const bytes = text => new TextEncoder().encode(text);
  const key = await crypto.subtle.importKey('raw', bytes(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, bytes('invite-limit:' + channel + ':' + destination)));
}

// A query that failed by throwing is the same as one that answered with an error.
const settled = query => Promise.resolve(query).then(result => result || {}, error => ({ error }));

/**
 * Count one send against the limits, with the service-role client.
 *   -> { ok: true }                                             go ahead
 *   -> { ok: false, limit: 'caller' | 'recipient' | 'invite' }  that limit is reached
 *   -> { ok: false, limit: null }                               the limits could not be checked
 *
 * The send writes its own row first and is then counted WITH that row, so two requests racing each other both see
 * both rows. Counting first and writing afterwards would let a burst of parallel requests all pass.
 *
 * The row is taken back only when the send is refused here. Once the caller goes on to hand the message to the
 * gateway the row stays, whether or not the gateway takes it, so a failing send cannot be retried without end.
 *
 * It fails closed: if the row cannot be written, or any of the counts cannot be read, or a count comes back without
 * the row just written in it, the send is refused.
 *
 * The row names the caller as actor_id and no athlete. access_log shows a signed-in user only rows that name an
 * athlete they can edit, so nobody can read a destination's hash back and insert rows of their own under it. A row
 * a user inserts under their own id can only use up their own allowance, and they can neither change nor delete one.
 */
export async function claimInviteSend({ db, channel, secret, userId, inviteId, destination, now = () => new Date(), log = () => {} } = {}) {
  const action = SEND_ACTION[channel];
  if (!db || !action || !secret || !userId || !inviteId || !destination) {
    throw new TypeError('claimInviteSend needs db, channel, secret, userId, inviteId and destination');
  }
  const to = await destinationKey(secret, channel, destination);
  const attempt = crypto.randomUUID();

  const claimed = await settled(db.from('access_log').insert({ actor_id: userId, athlete_id: null, action, detail: { invite_id: inviteId, to, attempt } }));
  if (claimed.error) {
    log(action + ': the send could not be recorded, so it was refused', claimed.error);
    return { ok: false, limit: null };
  }

  const since = new Date(now().getTime() - WINDOW_MS).toISOString();
  const sends = () => db.from('access_log').select('id', { count: 'exact', head: true }).eq('action', action);
  const answers = await Promise.all([
    settled(sends().eq('actor_id', userId).gte('created_at', since)),
    settled(sends().eq('detail->>to', to).gte('created_at', since)),
    settled(sends().eq('detail->>to', to).eq('actor_id', userId).gte('created_at', since)),
    settled(sends().eq('detail->>invite_id', inviteId)),
  ]);
  // A count that came back as anything but a whole number was not counted, whatever else the answer says. (A count
  // of NaN would otherwise pass: it is a number, and it is not greater than any limit.) Nor is zero believed: the row
  // written a moment ago belongs in every count, so a count without it cannot see this send, and a count that
  // cannot see this send has not seen the earlier ones either.
  const [byCaller, toThem, toThemByCaller, byInvite] = answers.map(({ count, error }) => (!error && Number.isInteger(count) && count >= 1 ? count : null));

  let refusal = null;
  if ([byCaller, toThem, toThemByCaller, byInvite].includes(null)) {
    refusal = { ok: false, limit: null };
    log(action + ': the sends could not be counted, so this one was refused', answers.map(({ count, error }) => ({ count: count ?? null, error: error ?? null })));
  } else if (byCaller > LIMITS.caller) refusal = { ok: false, limit: 'caller' };
  else if (toThemByCaller > LIMITS.toOne || toThem - toThemByCaller >= LIMITS.fromOthers) refusal = { ok: false, limit: 'recipient' };
  else if (byInvite > LIMITS.invite) refusal = { ok: false, limit: 'invite' };
  if (!refusal) return { ok: true };
  if (refusal.limit) log(action + ': the ' + refusal.limit + ' limit is reached, caller ' + userId + ', invite ' + inviteId);

  // A refused send must not count, or trying again while over a limit would keep the limit from ever clearing. If
  // the row cannot be removed it simply counts, which errs on the side of sending less.
  const released = await settled(db.from('access_log').delete().eq('action', action).eq('actor_id', userId).eq('detail->>attempt', attempt));
  if (released.error) log(action + ': a refused send could not be removed from the count', released.error);
  return refusal;
}
