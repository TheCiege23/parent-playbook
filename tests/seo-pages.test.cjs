// What a search engine, a link preview and an iPhone home screen need from the public pages.
// The standalone pages are hand-written files with their own <head>, so nothing but a test keeps a new
// one from shipping with no canonical, no preview image, or missing from the sitemap.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const ORIGIN = 'https://playbookbp.com';

// slug -> file. Every public page a person could be sent a link to.
const PAGES = {
  '/': 'index.html',
  '/coaches': 'coaches.html',
  '/organizations': 'organizations.html',
  '/youth-basketball-practice-plan': 'youth-basketball-practice-plan.html',
  '/privacy': 'privacy.html',
  '/terms': 'terms.html',
  '/datadeletion': 'datadeletion.html',
};
const attr = (html, re) => (re.exec(html) || [])[1];

// One test per rule, looping inside: the deck's suite count is read from the test() calls in the source.
test('every public page has a canonical, a description and a link preview', () => {
  for (const [slug, file] of Object.entries(PAGES)) {
    const html = read(file);
    assert.equal(attr(html, /<link rel="canonical" href="([^"]*)"/), ORIGIN + slug, file);
    assert.equal(attr(html, /<meta property="og:url" content="([^"]*)"/), ORIGIN + slug);
    assert.equal(attr(html, /<meta property="og:image" content="([^"]*)"/), ORIGIN + '/og.png');
    assert.equal(attr(html, /<meta name="twitter:card" content="([^"]*)"/), 'summary_large_image');
    assert.equal(attr(html, /<meta name="robots" content="([^"]*)"/), 'index,follow');
    assert.ok(attr(html, /<meta property="og:title" content="([^"]*)"/).length > 10);
    const description = attr(html, /<meta name="description" content="([^"]*)"/);
    assert.ok(description.length >= 50 && description.length <= 230, file + ' description is ' + description.length + ' characters');
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, file + ' has one h1');
    assert.match(html, /<html lang="en">/, file);
  }
});

test('every public page gives an iPhone a PNG home-screen icon', () => {
  // iOS ignores an SVG apple-touch-icon and uses a screenshot of the page instead.
  for (const file of Object.values(PAGES)) {
    assert.equal(attr(read(file), /<link rel="apple-touch-icon" href="([^"]*)"/), '/img/apple-touch-icon.png', file);
  }
});

test('the home-screen icon is a 180 pixel opaque PNG', () => {
  const png = fs.readFileSync(path.join(ROOT, 'img', 'apple-touch-icon.png'));
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.equal(png.readUInt32BE(16), 180);
  assert.equal(png.readUInt32BE(20), 180);
  // Colour type 2 is RGB with no alpha channel. iOS paints transparency black.
  assert.equal(png[25], 2);
});

test('the sitemap lists the pages worth finding, and only pages that are served', () => {
  const locs = [...read('sitemap.xml').matchAll(/<loc>([^<]*)<\/loc>/g)].map(m => m[1]);
  for (const slug of ['/', '/coaches', '/organizations', '/youth-basketball-practice-plan', '/privacy', '/terms']) {
    assert.ok(locs.includes(ORIGIN + slug), slug + ' is in the sitemap');
  }
  assert.equal(new Set(locs).size, locs.length, 'no duplicates');
  const docker = read('Dockerfile');
  for (const loc of locs) {
    const file = PAGES[loc.slice(ORIGIN.length)];
    assert.ok(file, loc + ' is a known page');
    // The image is an allowlist: a page missing from it is a 404 in production.
    assert.ok(new RegExp('COPY [^\\n]*\\b' + file.replace(/\./g, '\\.') + '\\b').test(docker), file + ' is copied into the image');
  }
  // Demo and tooling pages stay out of search.
  assert.doesNotMatch(locs.join(' '), /demo|deck|app-return|404/);
});

test('the service worker precaches the practice plan page beside the other standalone pages', () => {
  assert.match(read('sw.js'), /'\/coaches', '\/organizations', '\/youth-basketball-practice-plan'/);
});

// ---- the generated practice plan page ----
const builder = require('../tools/build-practice-page.cjs');

test('the practice plan page on disk is what the drill library generates', () => {
  assert.equal(read(builder.FILE), builder.render().replace(/\r\n/g, '\n'),
    'run: node tools/build-practice-page.cjs');
});

test('the practice plan page is one whole 45-minute practice with a source for the one outside fact', () => {
  const html = builder.render();
  const whens = [...html.matchAll(/<div class="when">(\d+)–(\d+) min<\/div>/g)].map(m => [Number(m[1]), Number(m[2])]);
  assert.equal(whens.length, 6);
  assert.equal(whens[0][0], 0);
  assert.equal(whens[whens.length - 1][1], 45);
  for (let i = 1; i < whens.length; i++) assert.equal(whens[i][0], whens[i - 1][1], 'blocks run end to end');
  for (const skill of ['Dribbling', 'Passing', 'Shooting', 'Defense']) assert.match(html, new RegExp('<b>' + skill + '</b>'));
  assert.match(html, /With 14 kids and 6 balls:/);
  assert.match(html, /href="https:\/\/www\.nba\.com\/[^"]+"[^>]*>NBA and USA Basketball Youth Guidelines<\/a>/);
  assert.match(html, /not attributed to an outside source/);
  // The same promises the in-app drills keep.
  assert.doesNotMatch(html.replace(/nobody sits out/gi, ''), /sits? out|eliminat|laps?\b|push-?ups|punish/i);
  assert.doesNotMatch(html, /undefined|NaN|\[object/);
  assert.equal(JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(html)[1])['@type'], 'Article');
});

// ---- the landing page ----
test('the landing page tells a volunteer coach what the app does for a team', () => {
  const html = read('index.html');
  const section = /<section id="coaches"[\s\S]*?<\/section>/.exec(html)[0];
  assert.match(section, /Run a practice/);
  assert.match(section, /href="\/youth-basketball-practice-plan"/);
  assert.match(section, /href="\/coaches"/);
  assert.match(section, /youth sports/);
  // Says what is not there yet, so a soccer coach is not promised soccer drills.
  assert.match(section, /Basketball has skill drills today\. Other sports get warm-ups, movement games and cool-downs\./);
  assert.match(html, /<a href="#coaches" data-scroll="#coaches">For coaches<\/a>/);
  assert.ok(html.indexOf('id="coaches"') > html.indexOf('id="invite"') && html.indexOf('id="coaches"') < html.indexOf('id="faq"'));
  assert.match(read('coaches.html'), /<section id="practice"[\s\S]*Run a practice[\s\S]*href="\/youth-basketball-practice-plan"/);
});

test('the landing page explains the week before the scan, and the nav follows the page', () => {
  const html = read('index.html');
  const order = [...html.matchAll(/<section id="([a-z-]+)"/g)].map(m => m[1]);
  assert.deepEqual(order, ['how', 'inside-week', 'start', 'progress', 'invite', 'coaches', 'faq']);
  const nav = /<nav class="lp-nav"[\s\S]*?<\/nav>/.exec(html)[0];
  // The section links are the ones that scroll; the menu's own "Sign in" (shown on the narrowest phones) is not one.
  const links = [...nav.matchAll(/data-scroll="#([a-z-]+)"/g)].map(m => m[1]);
  assert.equal(links.length, 6);
  assert.deepEqual(links, order.filter(id => links.includes(id)), 'nav links are in page order');
  // Every in-page link still has a section to land on.
  for (const id of new Set([...html.matchAll(/data-scroll="#([a-z-]+)"/g)].map(m => m[1]))) assert.ok(order.includes(id), '#' + id);
  // The scan section keeps its consent line and its link to the biometric policy.
  const scan = /<section id="progress"[\s\S]*?<\/section>/.exec(html)[0];
  assert.match(scan, /A signed release before every scan, and one tap to withdraw it\./);
  assert.match(scan, /href="\/privacy#biometric"[^>]*>Read how scan data is handled under Illinois BIPA, Texas CUBI and Washington's My Health My Data Act<\/a>/);
  assert.match(scan, /chest and waist are refused outright/);
});

test('the landing page structured data still parses', () => {
  const blocks = [...read('index.html').matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert.ok(blocks.length >= 1);
  for (const b of blocks) assert.ok(JSON.parse(b[1])['@context']);
});
