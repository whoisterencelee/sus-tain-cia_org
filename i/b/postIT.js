/* made by whoisterencelee */

/* sample setup
  let amazing = 0
  let iterate = 0

  postIT = {
    submit : 'https://functional.limited/forms',
    data : 'https://functional.limited/sustaincia.org/i/b/data/',
    dom : document.getElementById( 'posting' ),
    counter : function( j ){
	if( typeof j == 'undefined' ){
		amazing = 0
		iterate = 0
		return
	}
	if( j.y <= 0.5 ) amazing++
	else iterate++

	document.getElementById("yes").textContent = amazing
	document.getElementById("no").textContent = iterate
    },
    initPosition : function( p ){ return [ 0.5 , p.y <= 0.5 ? 0.25 : 0.75 ] },
    demostrate : true
  }
*/

// --- defaults

postIT = typeof postIT == 'object' ? postIT : {}
postIT.submit = postIT.submit ? postIT.submit : "https://functional.limited/forms"
postIT.dom = postIT.dom ? postIT.dom : document.getElementById( "posting" )
postIT.data = postIT.data ? postIT.data : "https://functional.limited/" + document.location.hostname + document.location.pathname + "data/" 
postIT.data = /\/$/.test( postIT.data ) ? postIT.data : postIT.data + "/"
const JSON_INIT = postIT.data + 'join.json';
postIT.demostration = typeof postIT.demostration == 'undefined' ? true : postIT.demostration

// Polling cadence. This is the only way we learn about other users' notes
// today. Once a notification channel exists, keep this as a safety net and
// raise it (e.g. postIT.setPollInterval(15000)) — notifications should call
// postIT.syncNow() for an immediate pull.
postIT.pollInterval = postIT.pollInterval ? Number(postIT.pollInterval) : 5000

let drag = null;
let dragging = false;
let pendingKeys = new Set();

// --- session ---------------------------------------------------------------

// Long, collision-resistant, filename-safe. 32 hex chars = 128 bits.
function generateSession() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Valid filename string: [A-Za-z0-9._-], no leading dot, reasonable length.
function validSession(s) {
  return typeof s === 'string'
      && /^[A-Za-z0-9_-][A-Za-z0-9._-]{7,127}$/.test(s)
      && !s.includes('..');
}

// On a bare visit: generate a session, adopt it into the URL, but read
// join.json for THIS load only (seed content so the board isn't empty).
// REMOTE_URL only flips to <session>.json once the user authors their first
// note (see focusout). Sharing that URL puts everyone on the same session.
function resolveSession() {
  const params = new URLSearchParams(location.search);
  const fromQuery = params.get('s');

  if (fromQuery && validSession(fromQuery)) {
    return { session: fromQuery, remote: postIT.data + encodeURIComponent(fromQuery) + '.json' };
  }

  // Bare visit: generate a session, adopt it into the URL, but stay on
  // join.json until the user commits their first note.
  const session = generateSession();
  params.set('s', session);
  try {
    const url = location.pathname + '?' + params.toString() + location.hash;
    history.replaceState(history.state, '', url);
  } catch {}
  return { session, remote: JSON_INIT };
}

const { session: SESSION, remote: INITIAL_REMOTE } = resolveSession();

// Mutable by design: join.json until this user commits their first note,
// then <session>.json. Shared-link visitors start on <session>.json already.
let REMOTE_URL = INITIAL_REMOTE;

const STORAGE_KEY = postIT.data + SESSION + '.json';
const PENDING_KEY = postIT.data + SESSION + '.pending';

// --- helpers ---------------------------------------------------------------

function applyPinned(note, x, y) {
  note.dataset.x = String(x);
  note.dataset.y = String(y);
  note.style.left = (x * 100) + '%';
  note.style.top  = (y * 100) + '%';
}

function viewportToPosting(clientX, clientY) {
  const pr = postIT.dom.getBoundingClientRect();
  return { x: (clientX - pr.left) / pr.width, y: (clientY - pr.top) / pr.height };
}

// composite key: (s, t, text)
function keyOf(n) {
  return JSON.stringify([String(n.s || ''), Number(n.t), String(n.text || '')]);
}

function normalize(p) {
  return {
    text: typeof p.text === 'string' ? p.text : '',
    t:    Number(p.t),
    s:    typeof p.s === 'string' && p.s ? p.s : SESSION,
    x:    Number(p.x),
    y:    Number(p.y),
  };
}

function validNote(p) {
  return Number.isFinite(p.t) && p.t
      && Number.isFinite(p.x) && Number.isFinite(p.y);
}

// later sources win on (s, t, text) collisions
function merge(...sources) {
  const byKey = new Map();
  for (const src of sources) for (const n of src) byKey.set(keyOf(n), n);
  return [...byKey.values()].sort(
    (a, b) => (a.t - b.t) || a.text.localeCompare(b.text)
  );
}

function hasCounter() {
  return typeof postIT !== 'undefined' && postIT && typeof postIT.counter === 'function';
}

// The canonical note payload: exactly the note data, nothing local-only.
// `s` is preserved from the element so remote notes keep their provenance
// and can be matched back to a live element on the next poll.
function noteToJSON(note) {
  return {
    text: note.textContent.trim(),
    t:    Number(note.dataset.t),
    s:    note.dataset.s || SESSION,
    x:    parseFloat(note.dataset.x),
    y:    parseFloat(note.dataset.y),
  };
}

// serialize() is pure note data. Pending state lives in pendingKeys.
function serialize() {
  if (hasCounter()) postIT.counter();
  return [...postIT.dom.querySelectorAll('.postIT')].map((note) => {
    const noteJSON = noteToJSON(note);
    if (hasCounter()) postIT.counter(noteJSON);
    return noteJSON;
  });
}

function storeLayout( layout = serialize() ) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify( layout )); } catch {}
}

function readCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!Array.isArray(raw)) return [];
    return raw.map(normalize).filter(validNote);
  } catch { return []; }
}

// --- spawn-button dodge ----------------------------------------------------
//
// Overlap between a note and a [data-spawn] button is a function of the
// CURRENT viewport, not of the stored coordinates: the same y=0.9 clears a
// bottom button on a tall desktop and sits on it on a short phone. So "don't
// overlap" can't be baked into the data. The dodge is display-only:
//   * dataset.x/y    = truth   (what noteToJSON / submit / syncNow compare)
//   * style.left/top = display (may differ, recomputed every layout)
// Because it's computed from truth and idempotent, running it on resize,
// on render, on sync, on spawn, and on exit-from-edit can't cause creep or
// polling thrash.

const SPAWN_PAD = 2; // visual px clearance from the button's border box

// Idle scale from CSS. The variable --postIT-scale is deliberately NOT
// overridden by :hover / .dragging / [contenteditable], so this reads the
// idle value regardless of the note's current interaction state. If the
// variable is missing, fall back to the current visual/layout ratio — which
// is only correct while the note isn't hovered/dragged/edited, hence last
// resort. Ensure `--postIT-scale` is defined (see CSS note).
function idleScaleOf(el) {
  const v = getComputedStyle(el).getPropertyValue('--postIT-scale').trim();
  const n = parseFloat(v);
  if (Number.isFinite(n) && n > 0) return n;
  const r = el.getBoundingClientRect();
  return el.offsetWidth ? r.width / el.offsetWidth : 1;
}

// Move a note's DISPLAY off any [data-spawn] button, choosing the NEAREST
// edge of the button (smallest displacement that fits in the frame). Writes
// style.left/top only; dataset stays at truth so syncNow can't yank it back.
function dodgeSpawn(note) {
  if (drag && drag.note === note) return; // live drag owns its position
  if (note.isContentEditable) return;     // don't jump under the caret

  const pr = postIT.dom.getBoundingClientRect();
  if (!pr.width || !pr.height) return;

  // Box anchored at TRUTH (dataset), not current style. style.left/top is
  // the note's CENTER because of `translate: -50% -50%`. Computing from
  // truth makes this idempotent: resize-back restores truth, re-running
  // can't creep.
  const cx = pr.left + parseFloat(note.dataset.x) * pr.width;
  const cy = pr.top  + parseFloat(note.dataset.y) * pr.height;

  // Idle half-extents only. Hover / drag / edit expand and are ALLOWED to
  // overlap by design (no empty ring around the button while idle).
  // offsetWidth/Height are layout size and ignore CSS `scale`, so
  // * idleScale / 2 is the idle visual half-size regardless of state.
  const s = idleScaleOf(note);
  const halfW = note.offsetWidth  * s / 2;
  const halfH = note.offsetHeight * s / 2;

  const top0    = cy - halfH;
  const bottom0 = cy + halfH;
  const left0   = cx - halfW;
  const right0  = cx + halfW;

  let bestFit = null; // smallest |d| that clears the button AND fits in frame
  let bestAny = null; // smallest |d| that clears the button (may overflow)

  for (const btn of document.querySelectorAll('[data-spawn]')) {
    const br = btn.getBoundingClientRect();

    // overlap against idle box, padded
    if (right0  <= br.left   - SPAWN_PAD) continue;
    if (left0   >= br.right  + SPAWN_PAD) continue;
    if (bottom0 <= br.top    - SPAWN_PAD) continue;
    if (top0    >= br.bottom + SPAWN_PAD) continue;

    // Four ways to clear this button. Each moves the note so its near
    // edge sits SPAWN_PAD away from the button's far edge. axis picks
    // which style property gets written.
    const cands = [
      { axis: 'y', d: br.top    - SPAWN_PAD - bottom0 }, // up
      { axis: 'y', d: br.bottom + SPAWN_PAD - top0    }, // down
      { axis: 'x', d: br.left   - SPAWN_PAD - right0  }, // left
      { axis: 'x', d: br.right  + SPAWN_PAD - left0   }, // right
    ];

    for (const c of cands) {
      if (!bestAny || Math.abs(c.d) < Math.abs(bestAny.d)) bestAny = c;

      const nl = c.axis === 'x' ? left0   + c.d : left0;
      const nr = c.axis === 'x' ? right0  + c.d : right0;
      const nt = c.axis === 'y' ? top0    + c.d : top0;
      const nb = c.axis === 'y' ? bottom0 + c.d : bottom0;

      const fits = nl >= pr.left && nr <= pr.right && nt >= pr.top && nb <= pr.bottom;
      if (fits && (!bestFit || Math.abs(c.d) < Math.abs(bestFit.d))) bestFit = c;
    }
  }

  const baseX = parseFloat(note.dataset.x);
  const baseY = parseFloat(note.dataset.y);
  const pick  = bestFit || bestAny;

  if (!pick) {
    // No overlap now: restore truth on both axes (also undoes any prior
    // dodge when the viewport grew back).
    note.style.left = (baseX * 100) + '%';
    note.style.top  = (baseY * 100) + '%';
    return;
  }

  if (pick.axis === 'x') {
    note.style.left = (baseX + pick.d / pr.width)  * 100 + '%';
    note.style.top  = (baseY * 100) + '%';          // other axis = truth
  } else {
    note.style.top  = (baseY + pick.d / pr.height) * 100 + '%';
    note.style.left = (baseX * 100) + '%';          // other axis = truth
  }
}

function dodgeAll() {
  for (const n of postIT.dom.querySelectorAll('.postIT')) dodgeSpawn(n);
}

let dodgeTimer = null;
function scheduleDodgeAll() {
  clearTimeout(dodgeTimer);
  dodgeTimer = setTimeout(dodgeAll, 100); // debounce resize storms
}
addEventListener('resize', scheduleDodgeAll);
addEventListener('orientationchange', scheduleDodgeAll);
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', scheduleDodgeAll);
}

// --- pending sidecar -------------------------------------------------------

function loadPending() {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_KEY));
    if (Array.isArray(raw)) pendingKeys = new Set(raw);
  } catch {}
}

function savePending() {
  try { localStorage.setItem(PENDING_KEY, JSON.stringify([...pendingKeys])); } catch {}
}

// Syncs both the source-of-truth Set and the DOM attribute used by CSS.
function markPending(n, el) {
  pendingKeys.add(keyOf(n));
  savePending();
  if (el) el.dataset.pending = '1';
}

function clearPending(n, el) {
  pendingKeys.delete(keyOf(n));
  savePending();
  if (el) delete el.dataset.pending;
}

// --- rendering -------------------------------------------------------------

// Must run before any render(), which wipes the initial markup.
function domDefaults() {
  return [...postIT.dom.querySelectorAll('.postIT')].map((note, i) => {
    const x = parseFloat(note.getAttribute('x'));
    const y = parseFloat(note.getAttribute('y'));
    const t = Number(note.getAttribute('t'));
    return {
      text: note.textContent.trim(),
      t:    Number.isFinite(t) && t ? t : Date.now() + i,
      s:    SESSION,
      x:    Number.isFinite(x) ? x : 0.5,
      y:    Number.isFinite(y) ? y : 0.5,
    };
  });
}

// Build one note element. Shared by full render() and incremental polling
// inserts, so polling never has to wipe the board.
function createNoteEl(p) {
  const note = document.createElement('div');
  note.classList.add('postIT', 'chip', 'animatedMove');
  note.textContent = p.text || '';
  note.dataset.t = String(p.t);
  note.dataset.s = p.s || SESSION;   // preserve provenance
  note.dataset.x = String(p.x);
  note.dataset.y = String(p.y);
  note.contentEditable = 'false';
  if (pendingKeys.has(keyOf(p))) note.dataset.pending = '1';

  // for animation
  let xi, yi;
  if (postIT.initPosition) [xi, yi] = postIT.initPosition(p);
  else [xi, yi] = [p.x, p.y];
  note.style.left = (xi * 100) + '%';
  note.style.top  = (yi * 100) + '%';

  // for animation
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      note.style.left = (Number(note.dataset.x) * 100) + '%';
      note.style.top  = (Number(note.dataset.y) * 100) + '%';
      // Dodge here, after the target is set: reads dataset (truth), writes
      // style. If it retargets the ongoing transition, the note animates to
      // target + dodge, which is the desired visual outcome. If dy == 0 the
      // write is a no-op (no new transition).
      dodgeSpawn(note);
    });
  });

  note.addEventListener('transitionend', function onDone() {
    note.classList.remove('animatedMove');
    document.querySelectorAll('[data-spawn]').forEach((button) => button.classList.add('animatedShake'));
    note.removeEventListener('transitionend', onDone);
  });

  return note;
}

function render(notes) {
  postIT.dom.innerHTML = '';
  for (const p of notes) postIT.dom.appendChild(createNoteEl(p));
  if (hasCounter()) {
    postIT.counter();
    notes.forEach((n) => postIT.counter(n));
  }
  // createNoteEl already dodges per-note in its second rAF; this is a
  // belt-and-braces pass for the (rare) case where the per-note rAF and
  // the transition interact oddly on a repaint boundary.
  requestAnimationFrame(dodgeAll);
}

// --- hydration -------------------------------------------------------------

async function fetchRemote() {
  const res = await fetch(REMOTE_URL, { cache: 'no-store' });
  if (!res.ok) throw new Error('remote ' + res.status);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('remote not array');
  return data.map(normalize).filter(validNote);
}

async function hydrate() {
  const domNotes = domDefaults();       // capture markup notes first
  loadPending();

  const cache = readCache();

  let remote = null;
  try { remote = await fetchRemote(); } catch {}

  let merged;
  if (remote) {
    // Remote is the source of truth: drop everything cache-only.
    // Only DOM defaults (permanent markup) and remote survive. Pending
    // notes are re-added so in-flight writes aren't lost.
    const pendingNotes = cache.filter((n) => pendingKeys.has(keyOf(n)));
    merged = merge(domNotes, pendingNotes, remote);

    if( REMOTE_URL != JSON_INIT ) postIT.demostration = false // this is not the first time anymore

    // Cache := current rendered state (remote + permanent DOM + pending).
    render(merged);
    storeLayout();

    // Prune pending keys for notes that no longer exist anywhere.
    const alive = new Set(merged.map(keyOf));
    let pruned = false;
    for (const k of [...pendingKeys]) {
      if (!alive.has(k)) { pendingKeys.delete(k); pruned = true; }
    }
    if (pruned) savePending();

    for (const n of merged) {
      if (pendingKeys.has(keyOf(n))) retryPending(n);
    }
  } else {
    // No remote: fall back to cache + permanent DOM defaults.
    merged = merge(domNotes, cache);
    render(merged);
  }

  startPolling();
}

async function retryPending(n) {
  const ok = await submitPostIT(n);
  if (!ok) return;

  const note = [...postIT.dom.querySelectorAll('.postIT')].find(
    (el) => Number(el.dataset.t) === Number(n.t) && el.textContent === n.text
  );
  clearPending(n, note);
  if (note) note.classList.remove('postit-error', 'postit-sending');
}

// --- polling ---------------------------------------------------------------

let pollTimer = null;
let pollInFlight = false;

// One sync tick: pull the current remote board, add notes we don't have, and
// adopt remote positions for existing notes. Additive — never re-renders.
// Also the public hook: call postIT.syncNow() when a notification arrives.
async function syncNow() {
  if (pollInFlight) return;
  // Don't sync underneath an authoring note (empty blur might resurrect
  // seed notes from join.json after the board was cleared on drag release).
  if ([...postIT.dom.querySelectorAll('.postIT')].some((n) => !n.dataset.t)) return;
  pollInFlight = true;
  try {
    const remote = await fetchRemote();

    for (const p of remote) {
      const el = [...postIT.dom.querySelectorAll('.postIT')].find((e) =>
        Number(e.dataset.t) === Number(p.t) &&
        (e.dataset.s || SESSION) === p.s &&
        e.textContent.trim() === (p.text || '').trim()
      );

      if (!el) {
        // createNoteEl dodges in its own rAF; no explicit dodge needed here.
        postIT.dom.appendChild(createNoteEl(p));
        if (hasCounter()) postIT.counter(p);
        continue;
      }

      // Local state wins while a note is pending submit, being dragged,
      // or being edited.
      if (pendingKeys.has(keyOf(p))) continue;
      if (drag && drag.note === el) continue;
      if (el.isContentEditable) continue;

      // Remote positions can move — other users may relocate a note.
      const cx = parseFloat(el.dataset.x);
      const cy = parseFloat(el.dataset.y);
      if (Math.abs(cx - p.x) > 1e-4 || Math.abs(cy - p.y) > 1e-4) {
        if (!el.classList.contains('animatedMove')) {
          el.classList.add('animatedMove');
          const done = () => {
            el.classList.remove('animatedMove');
            el.removeEventListener('transitionend', done);
          };
          el.addEventListener('transitionend', done);
        }
        applyPinned(el, p.x, p.y);
        // Re-dodge against the new truth on this viewport. Writes style,
        // retargets the ongoing transition to (p + dodge).
        dodgeSpawn(el);
      }
    }

    // Drop pending keys for notes that no longer exist on either side.
    const local = [...postIT.dom.querySelectorAll('.postIT')].map(noteToJSON).filter(validNote);
    const localKeys  = new Set(local.map(keyOf));
    const remoteKeys = new Set(remote.map(keyOf));
    let pruned = false;
    for (const k of [...pendingKeys]) {
      if (!localKeys.has(k) && !remoteKeys.has(k)) { pendingKeys.delete(k); pruned = true; }
    }
    if (pruned) savePending();

    storeLayout();
  } catch { /* remote unreachable: retry next tick */ }
  finally { pollInFlight = false; }
}

function startPolling() {
  if (pollTimer) return;
  if (document.hidden) return; // don't poll in background
  pollTimer = setInterval(syncNow, postIT.pollInterval);
}

function stopPolling() {
  if (!pollTimer) return
  clearInterval(pollTimer)
  pollTimer = null
}

document.addEventListener('visibilitychange', ()=>{
	if( document.hidden ) stopPolling()
	else {
		syncNow()
		startPolling()
	}
})

// --- future notification hook ---------------------------------------------
// When the notification channel lands, on receipt call postIT.syncNow() for
// an immediate pull, and raise the safety-net cadence, e.g.:
//   postIT.syncNow();
//   postIT.setPollInterval(15000);
postIT.syncNow = syncNow;
postIT.setPollInterval = function (ms) {
  postIT.pollInterval = Number(ms) || postIT.pollInterval;
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  startPolling();
};

hydrate();

// --- pointer / drag --------------------------------------------------------

postIT.dom.addEventListener('pointerdown', (e) => {
  if (dragging && drag && drag.isNew) return;
  if (e.target.closest('[data-spawn]')) return;
  const note = e.target.closest('.postIT');
  if (!note) return;
  if (note.isContentEditable) return;

  const pr = postIT.dom.getBoundingClientRect();
  const pointer = {
    x: (e.clientX - pr.left) / pr.width,
    y: (e.clientY - pr.top)  / pr.height,
  };

  // Read PRESENTATION, not truth: the note may be dodged (style ≠ dataset),
  // and grabbing must not jump by the dodge amount. endDrag will resolve
  // the drop position back into truth via applyPinned.
  const sx = parseFloat(note.style.left);
  const sy = parseFloat(note.style.top);
  const pos = {
    x: Number.isFinite(sx) ? sx / 100 : parseFloat(note.dataset.x),
    y: Number.isFinite(sy) ? sy / 100 : parseFloat(note.dataset.y),
  };

  drag = {
    note,
    pointerId: e.pointerId,
    grabOffset: { x: pointer.x - pos.x, y: pointer.y - pos.y },
    moved: false,
    isNew: false,
  };
  dragging = true;
  note.style.zIndex = 1000;
  note.classList.add('dragging');

  postIT.dom.setPointerCapture(e.pointerId);
  e.preventDefault();
});

postIT.dom.addEventListener('pointermove', (e) => {
  if (!dragging || !drag) return;
  const pr = postIT.dom.getBoundingClientRect();
  const x = (e.clientX - pr.left) / pr.width  - drag.grabOffset.x;
  const y = (e.clientY - pr.top)  / pr.height - drag.grabOffset.y;
  drag.note.style.left = (x * 100) + '%';
  drag.note.style.top  = (y * 100) + '%';
  drag.moved = true;
});

function endDrag(e) {
  if (!dragging || !drag) return;

  if (drag.isNew && e.pointerId === drag.pointerId) {
    drag.pointerId = null;
    return;
  }

  postIT.dom.releasePointerCapture(e.pointerId);

  const note = drag.note;
  note.classList.remove('dragging');
  const p = {
    x: parseFloat(note.style.left) / 100,
    y: parseFloat(note.style.top)  / 100,
  };
  // User's drop is deliberate: style -> dataset, resolving any dodge into
  // truth. Next render / resize may re-dodge against a different viewport.
  applyPinned(note, p.x, p.y);
  note.style.zIndex = '';

  if ( !postIT.demostration ) { // persist if not in demostration

  // Persist moved positions for existing notes. New notes (no `t` yet) are
  // committed by focusout instead.
  if (drag.moved && note.dataset.t) {

    const payload = noteToJSON(note);

    storeLayout();
    markPending(payload, note);

    note.classList.add('postit-sending');
    submitPostIT(payload)
      .then((ok) => {
        note.classList.remove('postit-sending');
        if (ok) clearPending(payload, note);
        else    note.classList.add('postit-error');
      })
      .catch(() => {
        note.classList.remove('postit-sending');
        note.classList.add('postit-error');
      });

  }}  // persist drag

  if (drag.isNew) {

    if ( postIT.demostration ) { // leaving demostration
      // remove all other notes
      [...postIT.dom.childNodes].filter( t => t!=note ).forEach( r => postIT.dom.removeChild( r ) )
      if (hasCounter()) postIT.counter();
      postIT.demostration = false
    }

    note.textContent = '';
    note.contentEditable = 'true';
    note.focus();
    const range = document.createRange();
    range.selectNodeContents(note);
    range.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  drag = null;
  dragging = false;
}

postIT.dom.addEventListener('pointerup', endDrag);
postIT.dom.addEventListener('pointercancel', endDrag);

// --- note commit -----------------------------------------------------------

postIT.dom.addEventListener('focusout', (e) => {
  const note = e.target.closest('.postIT');
  if (!note) return;

  note.contentEditable = 'false';

  // Exit from edit mode returns us to idle scale. If the drop position
  // (truth) overlaps a spawn button, dodge display-only so the button
  // stays tappable. Dataset is untouched; payload below still uses the
  // user's drop coordinates.
  dodgeSpawn(note);

  const txt = note.textContent.trim();

  if (!txt) {
    note.remove();
    storeLayout();
    return;
  }

  if (note.dataset.t) return;

  const t = Date.now();
  note.dataset.t = String(t);
  note.dataset.s = note.dataset.s || SESSION;

  // First authored note: flip this user from join.json to <session>.json so
  // subsequent polls (and this submit) land on the session's board.
  if (REMOTE_URL === JSON_INIT) {
    REMOTE_URL = postIT.data + encodeURIComponent(SESSION) + '.json';
  }

  const payload = noteToJSON(note);
  storeLayout();
  markPending(payload, note);

  note.classList.add('postit-sending');
  submitPostIT(payload)
    .then((ok) => {
      note.classList.remove('postit-sending');
      if (ok) clearPending(payload, note);
      else    note.classList.add('postit-error');
    })
    .catch(() => {
      note.classList.remove('postit-sending');
      note.classList.add('postit-error');
    });
});

async function submitPostIT({ text, x, y, t, s },
                            { maxAttempts = 6, baseDelay = 1000, maxDelay = 8000 } = {}) {
  const body = new URLSearchParams({
    text,
    x:  x.toFixed(4),
    y:  y.toFixed(4),
    t:  String(t),
    s:  String(s || SESSION),
    _next: 'https://sustaincia.org/i?success',
    _to:   'https://sustaincia.org/i/postIT',
  });

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch( postIT.submit , {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      if (res.type === 'opaqueredirect' || res.ok) return true;
    } catch { /* retry */ }

    if (attempt < maxAttempts) {
      const delay = Math.min(baseDelay * 2 ** (attempt - 1), maxDelay);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  return false;
}

// --- reset -----------------------------------------------------------------

postIT.dom.addEventListener('dblclick', (e) => {
  if (!e.shiftKey) return;
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(PENDING_KEY);
  location.reload();
});

// --- spawn -----------------------------------------------------------------

function newPostIT({ text = 'stick anywhere and tap' } = {}, evt) {
  evt.stopPropagation();
  evt.preventDefault();

  // If a note is mid-edit, blur it so focusout commits (has text) or removes (empty).
  const ae = document.activeElement;
  if (ae && ae !== document.body && postIT.dom.contains(ae) &&
      ae.classList && ae.classList.contains('postIT')) {
    ae.blur();
  }

  // If a previous spawn is still "held" in drag state, drop it.
  if (drag && drag.note && !drag.note.dataset.t) {
    drag.note.remove();
  }
  if (drag) {
    try { if (drag.pointerId != null) postIT.dom.releasePointerCapture(drag.pointerId); } catch {}
    if (drag.note) drag.note.classList.remove('dragging');
  }
  drag = null;
  dragging = false;

  // Sweep any other orphaned, never-committed notes.
  let swept = false;
  for (const n of [...postIT.dom.querySelectorAll('.postIT')]) {
    if (!n.dataset.t) { n.remove(); swept = true; }
  }
  if (swept) storeLayout();

  const note = document.createElement('div');
  note.classList.add('postIT', 'chip', 'dragging');
  note.textContent = text;
  note.contentEditable = 'false';

  postIT.dom.appendChild(note);

  const p0 = viewportToPosting(evt.clientX, evt.clientY);
  applyPinned(note, p0.x, p0.y);

  // Push off the spawn button immediately (nearest edge). Otherwise a note
  // the user never drags sits on top of the button and swallows its taps.
  dodgeSpawn(note);

  const pr = postIT.dom.getBoundingClientRect();
  const pointer = {
    x: (evt.clientX - pr.left) / pr.width,
    y: (evt.clientY - pr.top)  / pr.height,
  };

  // grabOffset must use the (possibly dodged) presentation, not p0, or the
  // first drag would jump by the dodge amount.
  const pinned = {
    x: parseFloat(note.style.left) / 100,
    y: parseFloat(note.style.top)  / 100,
  };

  drag = {
    note,
    pointerId: evt.pointerId,
    grabOffset: { x: pointer.x - pinned.x, y: pointer.y - pinned.y },
    moved: false,
    isNew: true,
  };
  dragging = true;
  note.style.zIndex = 1000;

  postIT.dom.setPointerCapture(evt.pointerId);

  note.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); note.blur(); }
  });

  return note;
}
