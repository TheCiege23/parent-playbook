// ===================================================================
//  LANDING PAGE — marketing shell in front of the SPA
// ===================================================================
// The landing page and the app share one URL (see the routing note in the design
// handoff): an installed phone has start_url:"/" baked into the manifest it cached
// at install time, so moving the app to /app would make every existing home-screen
// icon open the marketing page. Instead both live in index.html and the app boots
// on demand.
//
// Nothing above the fold depends on this file. If it never loads, the page still
// renders and reads correctly — only the CTAs stop working.

(function(){
  var landing = document.getElementById('landing');
  var root    = document.getElementById('root');

  // ---- boot the app ----
  var booted = false;
  var wired = false;                  // this page has been seen, so Back can come to it
  var pageY = 0, pageAt = null;       // where the visitor was on it
  // Either this page or the app.
  function show(app){
    if(landing) landing.hidden = app;
    if(root) root.hidden = !app;
    document.body.classList[app ? 'add' : 'remove']('in-app');
    document.documentElement.classList[app ? 'add' : 'remove']('pp-boot');
    if(app && wired && typeof overIn==='function') overIn();
  }
  function enterApp(mode){
    var again = booted;
    booted = true;
    if(wired){ pageY = window.scrollY || 0; pageAt = document.activeElement; }
    show(true);
    // Keep a real tab hash if there is one — overwriting /#journey with '#app' is what
    // broke deep links. Only stamp '#app' when the URL carries nothing useful.
    if(APP_HASHES.indexOf(location.hash) === -1){
      // Back returns to this page for somebody who came in from it. Anyone else never saw it, and the entry it left
      // behind only made their first press of Back do nothing.
      try{ history[wired ? 'pushState' : 'replaceState']({app:1},'','#app'); }catch(e){}
    }
    if(wired) window.scrollTo(0, 0);  // the app opened as far down as this page had been read, past its first line
    if(again) return reopen(mode);
    if(typeof initInstallBanner==='function') initInstallBanner();
    if(typeof handleStripeReturn==='function') handleStripeReturn();
    if(typeof boot==='function') boot(mode);
  }
  window.enterApp = enterApp;
  // In again after Back. Whatever was being filled in is still there, and somebody signed in goes to where they were.
  function reopen(mode){
    if(state.user){ if(state.shownTab) renderApp(state.shownTab); else overLook(); return; }
    if(document.getElementById(mode==='signup' ? 'obPage' : 'authform')) return overLook();
    if(mode==='signup' && ob.athlete.first) return obStep();       // they looked at the log-in form in between
    boot(mode);
  }
  // Every popstate comes here after js/sheets.js has had it (js/init.js); true when there is nothing more to do. Back
  // from the log-in form or the first sign-up question used to change the address and leave the form on the screen. The
  // next press left the site, and everything typed went with it.
  window.publicPageBack = function(){
    var app = isAppLink();
    // This page is not set up for somebody who came straight into the app. Signed out, that is a reload on the log-in
    // form, or a link to it, and Back is on its way to a page that has to be opened afresh.
    if(!wired){
      if(app || state.user) return false;
      location.reload(); return true;
    }
    if(app && !booted){ enterApp(); return true; }   // the other way round: a reload on this page, and then Forward
    if(app === !root.hidden) return !app;            // from one place to another on the same side
    show(app);
    if(app){ overLook(); return location.hash === '#app'; }
    window.scrollTo(0, pageY);
    if(pageAt && pageAt.focus) pageAt.focus({ preventScroll:true });
    return true;
  };

  // ---- who skips the marketing page ----
  // Installed users, anyone already signed in, and anyone arriving on a link that
  // only means something inside the app.
  function isInstalledMode(){
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
        || navigator.standalone === true;
  }
  // The App Store / Play Store build never shows the marketing page: whoever opened it has
  // already installed the app.
  function isNativeShell(){ return typeof isNativeApp==='function' && isNativeApp(); }
  // Every in-app tab, not just '#app'. Without the rest of these, opening
  // /#journey while signed in fell through to hasStoredSession(), and enterApp then
  // REPLACED the hash with '#app' — so #journey and #profile both silently landed on
  // the week screen. Deep links to a tab are the most natural thing to paste.
  // '#adult' is Your training (js/shell.js APP_TABS). Left out, a signed-in parent's /#adult link was rewritten to
  // '#app' before the app booted, so it opened the Week or child setup and never Your training.
  var APP_HASHES = ['#app','#week','#growth','#scan','#insights','#journey','#profile','#account','#activity','#adult'];
  function isAppLink(){
    var h = location.hash || '', s = location.search || '';
    return APP_HASHES.indexOf(h) !== -1
        || h.indexOf('type=recovery') !== -1
        || h.indexOf('access_token=') !== -1     // Supabase drops its auth hash here
        || s.indexOf('token_hash=') !== -1       // an email sign-in link verified in boot()
        || s.indexOf('invite=') !== -1
        || s.indexOf('source=pwa') !== -1        // the manifest's start_url
        || s.indexOf('paid=') !== -1 || s.indexOf('paycancel=') !== -1 || s.indexOf('stripe=') !== -1
        // A direct sign-in entry point for someone who isn't converting off THIS page's
        // own CTAs — e.g. coaches.html's "Already connected? Log in", where the visitor
        // already has an account and the marketing pitch below would just be in the way.
        || s.indexOf('login=1') !== -1;
  }
  // A synchronous guess at "is there a session" so a returning parent never sees a
  // flash of marketing. Supabase keeps its session under sb-<ref>-auth-token; the
  // real check still happens in boot(), this only decides what to paint first.
  function hasStoredSession(){
    try{
      for(var i=0;i<localStorage.length;i++){
        var k=localStorage.key(i);
        if(k && k.indexOf('sb-')===0 && k.indexOf('-auth-token')!==-1 && localStorage.getItem(k)) return true;
      }
    }catch(e){}
    return false;
  }
  // A first launch of the app goes where "Start free" goes: account-last setup, which has its own
  // "Already have an account? Log in" for someone reinstalling.
  if(isNativeShell()){ enterApp(hasStoredSession() || isAppLink() ? undefined : 'signup'); return; }
  if(isInstalledMode() || isAppLink() || hasStoredSession()){ enterApp(); return; }
  wired = true;

  // ---- CTAs ----
  // Every conversion action on this page lands on signup, not login.
  document.querySelectorAll('[data-start]').forEach(function(el){
    el.addEventListener('click', function(e){ e.preventDefault(); enterApp('signup'); });
  });
  document.querySelectorAll('[data-login]').forEach(function(el){
    el.addEventListener('click', function(e){ e.preventDefault(); enterApp('login'); });
  });

  // ---- section menu (phones and tablets) ----
  // Below 900px the six section links were hidden outright. The button in the header opens them as a panel under
  // it; choosing a link, pressing Escape or tapping anywhere else closes it again.
  var menuBtn = document.getElementById('lpMenuBtn'), head = menuBtn && menuBtn.closest('.lp-head');
  function setMenu(open){
    head.classList.toggle('open', open);
    menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  if(head && menuBtn){
    menuBtn.addEventListener('click', function(){ setMenu(!head.classList.contains('open')); });
    head.querySelectorAll('.lp-nav a').forEach(function(a){ a.addEventListener('click', function(){ setMenu(false); }); });
    document.addEventListener('keydown', function(e){
      if(e.key === 'Escape' && head.classList.contains('open')){ setMenu(false); menuBtn.focus(); }
    });
    // Both events: Safari on an iPhone sends no click for a tap on plain text or on the background, so there the
    // menu stayed open over the page until the button was found again. The panel floats over the page, so closing
    // it as the finger goes down moves nothing out from under the tap.
    ['pointerdown', 'click'].forEach(function(type){
      document.addEventListener(type, function(e){
        if(head.classList.contains('open') && !head.contains(e.target)) setMenu(false);
      });
    });
  }

  // ---- smooth scroll (sections carry scroll-margin-top for the fixed header) ----
  document.querySelectorAll('[data-scroll]').forEach(function(el){
    el.addEventListener('click', function(e){
      var t = document.querySelector(el.getAttribute('data-scroll'));
      if(!t) return;
      e.preventDefault();
      // Someone who has asked their device for less motion gets the jump, not the glide.
      var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      t.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block:'start' });
      // A plain link takes the keyboard and a screen reader along. Stopping it for the glide left them in the menu.
      var title = t.querySelector('h1,h2,h3') || t;
      title.setAttribute('tabindex', '-1'); title.focus({ preventScroll:true });
    });
  });

  // ---- FAQ accordion ----
  // Single-open, first item open, clicking the open item closes it. Answers stay in
  // the DOM (collapsed with max-height) so they remain indexable and match the
  // FAQPage structured data in the head.
  var qs = Array.prototype.slice.call(document.querySelectorAll('.lp-q'));
  qs.forEach(function(q, i){
    var btn = q.querySelector('button');
    var panel = q.querySelector('.lp-a');
    if(!btn || !panel) return;
    btn.addEventListener('click', function(){
      var open = q.getAttribute('data-open') === '1';
      qs.forEach(function(o){
        o.setAttribute('data-open','0');
        o.querySelector('button').setAttribute('aria-expanded','false');
        o.querySelector('.lp-a').setAttribute('aria-hidden','true');
      });
      if(!open){
        q.setAttribute('data-open','1');
        btn.setAttribute('aria-expanded','true');
        panel.setAttribute('aria-hidden','false');
      }
    });
  });

  // ---- install prompt ----
  // Chrome fires beforeinstallprompt once, early. Stash it so both the landing
  // page's Install button and the in-app banner can use it.
  var installBtn = document.getElementById('lpInstall');
  window.addEventListener('beforeinstallprompt', function(e){
    e.preventDefault();
    window.__ppInstallPrompt = e;
    if(installBtn) installBtn.hidden = false;
  });
  if(installBtn) installBtn.addEventListener('click', async function(){
    var d = window.__ppInstallPrompt;
    if(!d) return;
    d.prompt();
    try{ await d.userChoice; }catch(e){}
    window.__ppInstallPrompt = null;
    installBtn.hidden = true;
  });
  window.addEventListener('appinstalled', function(){
    window.__ppInstallPrompt = null;
    if(installBtn) installBtn.hidden = true;
  });

  // The footer's year is written into the page, so it would have gone on saying last year every January.
  var yr = document.getElementById('lpYear');
  if(yr) yr.textContent = String(new Date().getFullYear());
})();
