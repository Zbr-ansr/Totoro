// ---------- storage ----------
const STORAGE_KEY = 'dailyTodoData';

function loadData() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; }
  catch { return {}; }
}
function saveData(data) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  if (cloudRef) cloudRef.set({ days: data }).catch(() => {});
}

// ---------- cloud sync (Firebase Firestore) ----------
// Keeps the list in sync across every device using this exact config.
// Replace the placeholder values below with your own Firebase project's
// config: Firebase console → Project settings → Your apps → web app.
const firebaseConfig = {
  apiKey: "AIzaSyAaXLXZSngTLHr6-S6cR4tFSor9rWh8aJY",
  authDomain: "totoro-sync.firebaseapp.com",
  projectId: "totoro-sync",
  storageBucket: "totoro-sync.firebasestorage.app",
  messagingSenderId: "939434730810",
  appId: "1:939434730810:web:242f8b27158e4b6932dc03"
};
// A random, unguessable ID for this shared list. The Firestore security
// rule (see setup notes) only allows access to this exact document, so
// this ID is effectively the "password" for the shared list.
const LIST_ID = "afa62523-c587-42f7-b626-4b70908cff4c";

let cloudRef = null;
try {
  firebase.initializeApp(firebaseConfig);
  const db = firebase.firestore();
  db.enablePersistence().catch(() => {}); // keeps working offline
  cloudRef = db.collection('lists').doc(LIST_ID);
} catch {
  // Firebase isn't configured yet — the app still works locally on this device.
}

// ---------- date helpers ----------
function pad(n) { return String(n).padStart(2, '0'); }

function keyOf(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function keyToDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function todayKey() { return keyOf(new Date()); }
function addDays(key, n) {
  const d = keyToDate(key);
  d.setDate(d.getDate() + n);
  return keyOf(d);
}
const WEEKDAYS = ['SUN','MON','TUE','WED','THU','FRI','SAT'];
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function longHeader(key) {
  const d = keyToDate(key);
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()].toUpperCase()} ${d.getDate()}`;
}
function shortDate(key) {
  const d = keyToDate(key);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

// ---------- migration ----------
// Any unfinished task from a previous day physically moves into today's
// list. Its original creation date (task.originDate) never changes, so we
// can always tell it apart from a task actually created today.
function migrateInPlace(data) {
  const today = todayKey();
  if (!data[today]) data[today] = [];
  Object.keys(data)
    .filter(k => k < today)
    .sort()
    .forEach(k => {
      const finished = [];
      data[k].forEach(t => {
        if (t.done) finished.push(t);
        else data[today].push(t);
      });
      data[k] = finished;
    });
  return data;
}
// Same as above, but also persists the result (local + cloud). Only call
// this once we actually know what the source of truth is — never on the
// very first, unconfirmed local read (see boot section).
function migrate(data) {
  data = migrateInPlace(data);
  saveData(data);
  return data;
}

// ---------- highlighting ----------
function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const DATE_WORDS = 'today|tomorrow|tonight|tonite|yesterday|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const dateRegex = new RegExp(`\\b(?:${DATE_WORDS})\\b(?:\\s+\\d{1,2}(?:st|nd|rd|th)?)?|\\b\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?\\b`, 'gi');
const timeRegex = /\b(?:[01]?\d|2[0-3]):[0-5]\d\s?(?:am|pm)?\b|\b(?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s?(?:am|pm)\b/gi;

function highlight(text) {
  const found = [];
  for (const m of text.matchAll(timeRegex)) found.push({ start: m.index, end: m.index + m[0].length, cls: 'hl-time' });
  for (const m of text.matchAll(dateRegex)) found.push({ start: m.index, end: m.index + m[0].length, cls: 'hl-date' });
  found.sort((a, b) => a.start - b.start);

  const kept = [];
  let lastEnd = 0;
  for (const m of found) {
    if (m.start < lastEnd) continue; // drop overlaps, first match (time) wins ties
    kept.push(m);
    lastEnd = m.end;
  }

  let out = '', cursor = 0;
  for (const m of kept) {
    out += escapeHtml(text.slice(cursor, m.start));
    out += `<span class="${m.cls}">${escapeHtml(text.slice(m.start, m.end))}</span>`;
    cursor = m.end;
  }
  out += escapeHtml(text.slice(cursor));
  return out;
}

// ---------- schedule parsing (for chronological ordering) ----------
// Reads whatever date/time a task mentions and turns it into a single
// comparable timestamp, so tasks can be sorted the way they'd actually
// happen in a day, regardless of the order they were typed in.
function parseTimeString(s) {
  const m = s.trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s?(am|pm)?$/);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  return { h, m: min };
}

function resolveDateString(str, originKey) {
  str = str.trim().toLowerCase();
  const origin = keyToDate(originKey);
  origin.setHours(0, 0, 0, 0);

  if (str === 'today' || str === 'tonight' || str === 'tonite') return origin;
  if (str === 'tomorrow') { const d = new Date(origin); d.setDate(d.getDate() + 1); return d; }
  if (str === 'yesterday') { const d = new Date(origin); d.setDate(d.getDate() - 1); return d; }

  const weekdays = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  const wd = str.match(/^(sun|mon|tue|wed|thu|fri|sat)/);
  if (wd && !/\d/.test(str)) {
    const d = new Date(origin);
    d.setDate(d.getDate() + ((weekdays[wd[1]] - d.getDay() + 7) % 7));
    return d;
  }

  const months = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  const mo = str.match(/^([a-z]{3,9})\.?\s?(\d{1,2})?/);
  if (mo && months[mo[1].slice(0, 3)] !== undefined) {
    const day = mo[2] ? parseInt(mo[2], 10) : origin.getDate();
    const d = new Date(origin.getFullYear(), months[mo[1].slice(0, 3)], day);
    if (d < origin) d.setFullYear(d.getFullYear() + 1);
    return d;
  }

  const num = str.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (num) {
    const mo2 = parseInt(num[1], 10) - 1, day2 = parseInt(num[2], 10);
    const year = num[3] ? (num[3].length === 2 ? 2000 + parseInt(num[3], 10) : parseInt(num[3], 10)) : origin.getFullYear();
    const d = new Date(year, mo2, day2);
    if (!num[3] && d < origin) d.setFullYear(d.getFullYear() + 1);
    return d;
  }
  return null;
}

// Returns a timestamp if the task mentions a date and/or time, else null
// (unscheduled tasks sort after scheduled ones, in the order added).
function scheduleValue(task) {
  const timeMatch = [...task.text.matchAll(timeRegex)][0];
  const dateMatch = [...task.text.matchAll(dateRegex)][0];
  const time = timeMatch ? parseTimeString(timeMatch[0]) : null;
  const date = dateMatch ? resolveDateString(dateMatch[0], task.originDate) : null;
  if (!time && !date) return null;
  const base = date ? new Date(date) : keyToDate(task.originDate);
  base.setHours(time ? time.h : 0, time ? time.m : 0, 0, 0);
  return base.getTime();
}

// ---------- app state ----------
// Only migrate in-place for this first paint — do NOT push to cloud yet.
// We haven't heard from Firestore at all at this point, so pushing here
// would overwrite another device's data with this device's stale copy.
let data = migrateInPlace(loadData());
let viewingKey = todayKey();
let priorityActive = false;

// ---------- dom ----------
const listEl = document.getElementById('list');
const dateStamp = document.getElementById('dateStamp');
const dateSub = document.getElementById('dateSub');
const prevBtn = document.getElementById('prevBtn');
const nextBtn = document.getElementById('nextBtn');
const addBar = document.getElementById('addBar');
const addForm = document.getElementById('addForm');
const taskInput = document.getElementById('taskInput');
const priorityToggle = document.getElementById('priorityToggle');

// tier 0 = today's priority tasks, 1 = migrated tasks, 2 = today's normal tasks
function tierOf(t, viewKey) {
  if (t.originDate !== viewKey) return 1;
  return t.priority ? 0 : 2;
}

function render() {
  const tasks = data[viewingKey] || [];
  const sorted = [...tasks].sort((a, b) => {
    const tierDiff = tierOf(a, viewingKey) - tierOf(b, viewingKey);
    if (tierDiff !== 0) return tierDiff;
    const av = scheduleValue(a), bv = scheduleValue(b);
    if (av !== null && bv !== null) return av - bv;
    if (av !== null) return -1;
    if (bv !== null) return 1;
    return a.createdAt - b.createdAt;
  });

  dateStamp.textContent = longHeader(viewingKey);
  const open = tasks.filter(t => !t.done).length;
  const done = tasks.length - open;
  dateSub.textContent = tasks.length ? `${open} open · ${done} done` : '';

  listEl.innerHTML = sorted.length
    ? sorted.map(rowHtml).join('')
    : `<li class="empty">Nothing here yet.</li>`;

  const isToday = viewingKey === todayKey();
  addBar.style.display = isToday ? '' : 'none';
  nextBtn.disabled = isToday;
  if (!isToday && !tasks.length) {
    listEl.innerHTML += `<li class="history-note">Viewing history</li>`;
  }
}

function rowHtml(t) {
  const migrated = t.originDate !== viewingKey;
  const classes = ['task'];
  if (t.done) classes.push('done');
  if (t.priority) classes.push('priority');
  if (migrated) classes.push('migrated');
  const badge = migrated ? `<span class="badge">↳ ${shortDate(t.originDate)}</span>` : '';
  return `<li class="${classes.join(' ')}" data-id="${t.id}">
      <button class="check" aria-label="Toggle done"></button>
      <span class="text">${highlight(t.text)}</span>
      ${badge}
      <button class="del" aria-label="Delete task">×</button>
    </li>`;
}

// ---------- actions ----------
function addTask(text, priority) {
  const key = todayKey();
  if (!data[key]) data[key] = [];
  data[key].push({
    id: crypto.randomUUID(),
    text,
    priority,
    done: false,
    originDate: key,
    createdAt: Date.now()
  });
  saveData(data);
  render();
}

function toggleDone(id) {
  const list = data[viewingKey] || [];
  const t = list.find(t => t.id === id);
  if (t) { t.done = !t.done; saveData(data); render(); }
}

function deleteTask(id) {
  data[viewingKey] = (data[viewingKey] || []).filter(t => t.id !== id);
  saveData(data);
  render();
}

// ---------- events ----------
listEl.addEventListener('click', e => {
  const li = e.target.closest('.task');
  if (!li) return;
  const id = li.dataset.id;
  if (e.target.closest('.check')) toggleDone(id);
  if (e.target.closest('.del')) deleteTask(id);
});

priorityToggle.addEventListener('click', () => {
  priorityActive = !priorityActive;
  priorityToggle.classList.toggle('active', priorityActive);
  priorityToggle.setAttribute('aria-pressed', String(priorityActive));
});

addForm.addEventListener('submit', e => {
  e.preventDefault();
  const text = taskInput.value.trim();
  if (!text) return;
  addTask(text, priorityActive);
  taskInput.value = '';
  priorityActive = false;
  priorityToggle.classList.remove('active');
  priorityToggle.setAttribute('aria-pressed', 'false');
  taskInput.focus();
});

prevBtn.addEventListener('click', () => { viewingKey = addDays(viewingKey, -1); render(); });
nextBtn.addEventListener('click', () => {
  if (viewingKey < todayKey()) { viewingKey = addDays(viewingKey, 1); render(); }
});

// ---------- boot ----------
render();

if (cloudRef) {
  cloudRef.onSnapshot(snap => {
    // If the cloud already has a list, it's the source of truth — take it
    // and re-render. Only if truly nothing exists yet does this device's
    // local copy become the seed (first-ever use, on any device).
    data = snap.exists ? migrate(snap.data().days || {}) : migrate(data);
    render();
  });
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
