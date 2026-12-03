/* made by whoisterencelee */

const STORAGE_KEY = document.location.href + 'postIT.v1';
const FORM_URL    = 'https://functional.limited/forms';
const JOIN_URL    = 'https://' + document.location.hostname + '/sustaincia.org/i/b/data/join.json';
const posting     = document.getElementById('posting');

let drag = null;
let dragging = false;

function applyPinned(note, x, y) {
  note.dataset.x = String(x);
  note.dataset.y = String(y);
  note.style.left = (x * 100) + '%';
  note.style.top  = (y * 100) + '%';
}

function viewportToPosting(clientX, clientY) {
  const pr = posting.getBoundingClientRect();
  return { x: (clientX - pr.left) / pr.width, y: (clientY - pr.top) / pr.height };
}

// composite key: (t, text)
function keyOf(n) {
  return JSON.stringify([Number(n.t), String(n.text || '')]);
}

function normalize(p) {
  return {
    text:    typeof p.text === 'string' ? p.text : '',
    t:       Number(p.t),
    x:       Number(p.x),
    y:       Number(p.y),
    pending: !!p.pending,
  };
}

function validNote(p) {
  return Number.isFinite(p.t) && p.t
      && Number.isFinite(p.x) && Number.isFinite(p.y);
}

// later sources win on (t, text) collisions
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

function serialize() {
  if (hasCounter()) postIT.counter();
  return [...posting.querySelectorAll('.postIT')].map((note) => {
    const noteJSON = {
      text:    note.textContent,
      t:       Number(note.dataset.t) || 0,
      x:       parseFloat(note.dataset.x),
      y:       parseFloat(note.dataset.y),
      pending: note.dataset.pending === '1',
    };
    if (hasCounter()) postIT.counter(noteJSON);
    return noteJSON;
  });
}

function saveLayout( layout = serialize() ) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify( layout )); } catch {}
}

function readCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!Array.isArray(raw)) return [];
    return raw.map(normalize).filter(validNote);
  } catch { return []; }
}

// Must run before any render(), which wipes the initial markup.
function domDefaults() {
  return [...posting.querySelectorAll('.postIT')].map((note, i) => {
    const x = parseFloat(note.getAttribute('x'));
    const y = parseFloat(note.getAttribute('y'));
    const t = Number(note.getAttribute('t'));
    return {
      text:    note.textContent,
      t:       Number.isFinite(t) && t ? t : Date.now() + i,
      x:       Number.isFinite(x) ? x : 0.5,
      y:       Number.isFinite(y) ? y : 0.5,
      pending: false,
    };
  });
}

function render(notes) {
  posting.innerHTML = '';
  for (const p of notes) {
    const note = document.createElement('div');
    note.classList.add('postIT', 'chip');
    note.textContent = p.text || '';
    note.dataset.t = String(p.t);
    note.contentEditable = 'false';
    if (p.pending) note.dataset.pending = '1';
    applyPinned(note, p.x, p.y);
    posting.appendChild(note);
  }
  if (hasCounter()) {
    postIT.counter();
    notes.forEach((n) => postIT.counter(n));
  }
}

async function fetchRemote() {
  const res = await fetch(JOIN_URL, { cache: 'no-store' });
  if (!res.ok) throw new Error('remote ' + res.status);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('remote not array');
  return data.map(normalize).filter(validNote);
}

async function hydrate() {
  const dom   = domDefaults();       // capture markup notes first
  const cache = readCache();

  if (cache.length) render(cache);   // instant first paint

  let remote = null;
  try { remote = await fetchRemote(); } catch {}

  const pending = cache.filter((p) => p.pending);

  // Remote is the source of truth on reload; DOM defaults are permanent,
  // pending entries survive so they can be retried.
  const merged = remote
    ? merge(dom, pending, remote)
    : merge(dom, cache);             // offline: keep cache, don't wipe

  render(merged);
  if (remote) saveLayout();          // cache := current rendered state

  if (remote) for (const p of pending) retryPending(p);
}

async function retryPending(n) {
  const ok = await submitPostIT(n);
  if (!ok) return;
  const note = [...posting.querySelectorAll('.postIT')].find(
    (el) => Number(el.dataset.t) === n.t && el.textContent === n.text
  );
  if (note) {
    delete note.dataset.pending;
    note.classList.remove('postit-error', 'postit-sending');
  }
  saveLayout();
}

hydrate();

posting.addEventListener('pointerdown', (e) => {
  if (dragging && drag && drag.isNew) return;
  if (e.target.closest('[data-spawn]')) return;
  const note = e.target.closest('.postIT');
  if (!note) return;
  if (note.isContentEditable) return;

  const pr = posting.getBoundingClientRect();
  const pointer = {
    x: (e.clientX - pr.left) / pr.width,
    y: (e.clientY - pr.top)  / pr.height,
  };
  const pos = {
    x: parseFloat(note.dataset.x),
    y: parseFloat(note.dataset.y),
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

  posting.setPointerCapture(e.pointerId);
  e.preventDefault();
});

posting.addEventListener('pointermove', (e) => {
  if (!dragging || !drag) return;
  const pr = posting.getBoundingClientRect();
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

  posting.releasePointerCapture(e.pointerId);

  const note = drag.note;
  note.classList.remove('dragging');
  const p = {
    x: parseFloat(note.style.left) / 100,
    y: parseFloat(note.style.top)  / 100,
  };
  applyPinned(note, p.x, p.y);
  note.style.zIndex = '';

  // NOTE: drag positions are intentionally NOT persisted.
  // Remote is the source of truth on reload, so saving here would only
  // cause a visible "snap back" on the next first paint.

  if (drag.isNew) {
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

posting.addEventListener('pointerup', endDrag);
posting.addEventListener('pointercancel', endDrag);

posting.addEventListener('focusout', (e) => {
  const note = e.target.closest('.postIT');
  if (!note) return;

  note.contentEditable = 'false';
  const txt = note.textContent.trim();

  if (!txt) {
    note.remove();
    saveLayout();
    return;
  }

  if (note.dataset.t) return;

  const t = Date.now();
  note.dataset.t = String(t);
  note.dataset.pending = '1';       // in cache until POST confirms
  saveLayout();

  const x = parseFloat(note.dataset.x);
  const y = parseFloat(note.dataset.y);

  note.classList.add('postit-sending');
  submitPostIT({ text: txt, x, y, t })
    .then((ok) => {
      note.classList.remove('postit-sending');
      if (ok) {
        delete note.dataset.pending;
        saveLayout();
      } else {
        note.classList.add('postit-error');
      }
    })
    .catch(() => {
      note.classList.remove('postit-sending');
      note.classList.add('postit-error');
    });
});

async function submitPostIT({ text, x, y, t },
                            { maxAttempts = 6, baseDelay = 1000, maxDelay = 8000 } = {}) {
  const body = new URLSearchParams({
    text,
    x:  x.toFixed(4),
    y:  y.toFixed(4),
    t:  String(t),
    _next: 'https://sustaincia.org/i?success',
    _to:   'https://sustaincia.org/i/postIT',
  });

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(FORM_URL, {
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

posting.addEventListener('dblclick', (e) => {
  if (!e.shiftKey) return;
  localStorage.removeItem(STORAGE_KEY);
  location.reload();
});

function newPostIT({ text = 'stick anywhere' } = {}, evt) {
  evt.stopPropagation();
  evt.preventDefault();

  // If a note is mid-edit, blur it so focusout commits (has text) or removes (empty).
  const ae = document.activeElement;
  if (ae && ae !== document.body && posting.contains(ae) &&
      ae.classList && ae.classList.contains('postIT')) {
    ae.blur();
  }

  // If a previous spawn is still "held" in drag state, drop it.
  if (drag && drag.note && !drag.note.dataset.t) {
    drag.note.remove();
  }
  if (drag) {
    try { if (drag.pointerId != null) posting.releasePointerCapture(drag.pointerId); } catch {}
    if (drag.note) drag.note.classList.remove('dragging');
  }
  drag = null;
  dragging = false;

  // Sweep any other orphaned, never-committed notes.
  let swept = false;
  for (const n of [...posting.querySelectorAll('.postIT')]) {
    if (!n.dataset.t) { n.remove(); swept = true; }
  }
  if (swept) saveLayout();

  const note = document.createElement('div');
  note.classList.add('postIT', 'chip', 'dragging');
  note.textContent = text;
  note.contentEditable = 'false';

  posting.appendChild(note);

  const p0 = viewportToPosting(evt.clientX, evt.clientY);
  applyPinned(note, p0.x, p0.y);

  const pr = posting.getBoundingClientRect();
  const pointer = {
    x: (evt.clientX - pr.left) / pr.width,
    y: (evt.clientY - pr.top)  / pr.height,
  };

  drag = {
    note,
    pointerId: evt.pointerId,
    grabOffset: { x: pointer.x - p0.x, y: pointer.y - p0.y },
    moved: false,
    isNew: true,
  };
  dragging = true;
  note.style.zIndex = 1000;

  posting.setPointerCapture(evt.pointerId);

  note.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); note.blur(); }
  });

  return note;
}
