// The small script in <head> that saves a page whose own scripts do not come.
// A file of its own: app/layout.tsx writes it into the HTML, and from here it
// does not get into the code of every page as well.
import { PAGES, TURN_KEY } from "./siteUpdate";
import { SESSION_KEY } from "./supabaseUrl";

/**
 * Runs in <head>. When a script that the page itself names does not come, the visitor
 * looks at a dead page: nothing answers his taps and no error is shown. Two cures:
 *
 * 1. The page loads again, at once. If that does not help, every 15 seconds until it
 *    runs: a dead page has nothing to lose, so it does not wait as long as
 *    takeReloadTurn, but it leaves the same note.
 * 2. The failed tag goes. The loader of Next would find it and wait for it for ever;
 *    without it, it loads the file again and reports a missing one (app/error.tsx).
 *    So when the loader is there already, it gets three seconds before the page reloads:
 *    on the way from Wi-Fi to the mobile network a file often fails just once.
 *
 * A kept page is complete, so it is not the cause, and without a line it is all he
 * has. It goes only if it names the very file that failed.
 *
 * Next writes its own tags above this one, and it does not hold up the page (app/layout.tsx).
 * So a file may have failed before the listener is there: the last line looks back; 0 = no
 * answer came at all.
 *
 * And it keeps the last press, because the page looks ready before its code is here: AutoUpdate
 * gives it to its button as soon as there is somebody to answer. The first line of all: a customer
 * does not see the button of a guest in the header (the mark of SignedInMark.tsx), and the menu of a
 * manager has its place (SiteHeader.tsx; the cache is that of lib/identity.ts). (Single quotes and one line: Next writes the text into every page twice,
 * and like this both compress almost as one.)
 */
export const HEAD_GUARD = `(function(){
try{if(localStorage.getItem('${SESSION_KEY}')){document.documentElement.dataset.signedIn=1;if((localStorage.getItem('kt_identity_v1')||'').includes('"role":"manager"'))document.documentElement.dataset.manager=1}}catch(_){}
var k='${TURN_KEY}',me=location.origin+location.pathname,again=function(){location.reload()},go=function(u){
if(window.ktRuns)return;
var at=0;try{at=JSON.parse(sessionStorage.getItem(k)||'{}').at||0}catch(_){}
if(!navigator.onLine||15e3>Math.abs(Date.now()-at)){setTimeout(go,15e3,u);return}
try{sessionStorage.setItem(k,JSON.stringify({why:'files',tries:1,at:Date.now()}))}catch(_){return}
if(!window.caches)return again();
caches.open('${PAGES}').then(function(c){return c.match(me).then(function(r){return r?r.text():''}).then(function(t){return t.includes(new URL(u).pathname)?c.delete(me):0})}).then(again,again)},
failed=function(t){var u=t.tagName=='SCRIPT'?t.src:t.rel=='stylesheet'?t.href:'';if((u||'').includes('/_next/static/')){if(t.src)t.remove();var T=window.TURBOPACK;!T||Array.isArray(T)?go(u):setTimeout(go,3e3,u)}};
addEventListener('error',function(e){if(e.target)failed(e.target)},true);
addEventListener('click',function(e){if(!window.ktRuns)window.ktTap=e},true);
performance.getEntriesByType('resource').forEach(function(x){if(x.responseStatus>=400||x.responseStatus===0&&!x.decodedBodySize)document.querySelectorAll('script[src],link[rel=stylesheet]').forEach(function(t){if((t.src||t.href)==x.name)failed(t)})});
})()`.replaceAll("\n", "");
