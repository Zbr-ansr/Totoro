// ===================================================================
// Totoro — daily checklist, saved on the device and in the owner's private
// Firestore list once signed in
// ===================================================================

// ---------- firebase setup ----------
// Paste your Firebase project's config here (Firebase console > Project
// settings > General > Your apps > SDK setup and configuration).
// This is safe to keep in client code — it is not a secret. The Firestore
// security rule, which only lets the owner's signed-in account through, is
// what actually restricts access.
const firebaseConfig = {
  apiKey: "AIzaSyAaXLXZSngTLHr6-S6cR4tFSor9rWh8aJY",
  authDomain: "totoro-sync.firebaseapp.com",
  projectId: "totoro-sync",
  storageBucket: "totoro-sync.firebasestorage.app",
  messagingSenderId: "939434730810",
  appId: "1:939434730810:web:242f8b27158e4b6932dc03"
};
const LIST_ID = "afa62523-c587-42f7-b626-4b70908cff4c";

// If Google's library can't be loaded (bad connection), the app still opens
// and works from the tasks stored on this device.
let auth = null, db = null, listDocRef = null;
// On some phones the browser's IndexedDB database never answers, which froze
// sign-in. Hiding it from this page makes Firebase keep the login in
// localStorage instead. Tasks are in localStorage already, so nothing is lost.
try { Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true }); } catch {}

if (typeof firebase !== 'undefined' && firebase.auth && firebase.firestore) {
  firebase.initializeApp(firebaseConfig);
  auth = firebase.auth();
  db = firebase.firestore();
  listDocRef = db.collection('lists').doc(LIST_ID);
}

// ---------- local cache (flat task map) ----------
// Every task is stored once, keyed by id, instead of nested in per-day
// arrays. This is the key structural change: arrays can't be merged safely
// (two devices editing different tasks in the same array produce a
// conflict), but individual records keyed by id + a modified timestamp can.
const LOCAL_KEY = 'totoroTasksV2';

function loadLocalTasks() {
  try { return JSON.parse(localStorage.getItem(LOCAL_KEY)) || {}; }
  catch { return {}; }
}
function saveLocalTasks(tasks) {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(tasks));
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

// ---------- flat map <-> day-bucketed view ----------
// task shape: { id, text, priority, done, deleted,
//               originDate (immutable, day it was created — used for the
//                 "migrated from" badge and schedule fallback),
//               bucketDate (day it's currently filed under — this is what
//                 moves when a task migrates),
//               createdAt, modifiedAt }

function deriveDayBuckets(tasks) {
  const buckets = {};
  Object.values(tasks).forEach(t => {
    if (t.deleted) return;
    if (!buckets[t.bucketDate]) buckets[t.bucketDate] = [];
    buckets[t.bucketDate].push(t);
  });
  return buckets;
}

// ---------- migration ----------
// Unfinished tasks physically move (bucketDate) into today. Finished tasks
// never move. This must hold even right after a merge with the other
// device's data, which is why it only ever runs against the merged map,
// gated below, and never against a raw/possibly-stale remote snapshot.
function applyMigration(tasks, today) {
  let changed = false;
  Object.values(tasks).forEach(t => {
    if (t.deleted) return;
    if (t.bucketDate < today && !t.done) {
      // modifiedAt is left alone: carrying a task forward is not an edit, and
      // must never beat a newer tick or delete made on another device.
      t.bucketDate = today;
      changed = true;
    }
  });
  return changed;
}

// Local-only, instant-paint pass — no cloud read or write, so it can never
// overwrite the other device's data. Safe to call on every boot before the
// network has responded at all.
function migrateInPlace() {
  const tasks = loadLocalTasks();
  applyMigration(tasks, todayKey());
  saveLocalTasks(tasks);
  return tasks;
}

// ---------- merge ----------
// Last-write-wins PER TASK (by modifiedAt), never per document. This is the
// actual fix for devices overwriting each other: a whole-document overwrite
// throws away anything the other device did since its last sync; this only
// ever replaces a single task with a newer version of that same task, and
// keeps every task the other side doesn't know about yet.
function mergeTaskMaps(a, b) {
  const merged = {};
  const ids = new Set([...Object.keys(a), ...Object.keys(b)]);
  ids.forEach(id => {
    const x = a[id], y = b[id];
    if (x && y) merged[id] = (x.modifiedAt >= y.modifiedAt) ? x : y;
    else merged[id] = x || y;
  });
  return merged;
}

// True if this device has a task, or a newer version of one, that the cloud lacks.
function needsUpload(local, remote) {
  return Object.keys(local).some(id =>
    !remote[id] || local[id].modifiedAt > remote[id].modifiedAt);
}

// ---------- highlighting ----------
function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const DATE_WORDS = 'today|tomorrow|tonight|tonite|yesterday|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const dateRegex = new RegExp(`\\b(?:${DATE_WORDS})\\b(?:\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?!\\s?(?:am|pm)|:))?|\\b\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?\\b`, 'gi');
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
let tasksMap = migrateInPlace();       // flat map — source of truth
let data = deriveDayBuckets(tasksMap); // derived day-bucketed view for rendering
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
const micBtn = document.getElementById('micBtn');
const confirmAdd = document.getElementById('confirmAdd');
const confirmText = confirmAdd.querySelector('.ca-text');

// tier 0 = today's priority tasks, 1 = migrated tasks, 2 = today's normal tasks
function tierOf(t, viewKey) {
  if (t.bucketDate !== viewKey) return 1;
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
  const migrated = t.bucketDate !== viewingKey;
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
// Every action updates the local flat map + localStorage + UI immediately
// (so the app never waits on the network to feel responsive), then
// schedules a debounced, merge-based push to Firestore.
function addTask(text, priority) {
  const key = todayKey();
  const id = crypto.randomUUID();
  const now = Date.now();
  tasksMap[id] = {
    id, text, priority, done: false, deleted: false,
    originDate: key, bucketDate: key,
    createdAt: now, modifiedAt: now
  };
  commitLocal();
}

function toggleDone(id) {
  const t = tasksMap[id];
  if (!t) return;
  t.done = !t.done;
  t.modifiedAt = Date.now();
  commitLocal();
}

function deleteTask(id) {
  const t = tasksMap[id];
  if (!t) return;
  // Tombstone rather than remove outright — a hard delete can't be merged
  // safely (the other device would just re-add it back thinking it's new).
  t.deleted = true;
  t.modifiedAt = Date.now();
  commitLocal();
}

function commitLocal() {
  saveLocalTasks(tasksMap);
  data = deriveDayBuckets(tasksMap);
  render();
  schedulePush();
}

// ---------- sync ----------
// Nothing is read from or written to the cloud until the owner signs in.
let user = null;
let unsubscribe = null;
let pushTimer = null;
let lastError = '';  // why the last save failed, until one works

function schedulePush() {
  if (!user) return;
  setCloudStatus('saving');
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushToServer, 500);
}

// Flush any pending push immediately if the app is backgrounded/closed, so
// a task added right before switching apps doesn't just sit unsynced.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && pushTimer) pushToServer();
});

const RETRY_DELAY = 30000;
const SAVE_TIMEOUT = 20000;

function onCloudError(err) {
  console.error('Totoro sync:', err);
  if (!user) return;
  if (err.code === 'permission-denied') { setCloudStatus('denied'); return; }
  lastError = err.code || 'unknown';
  setCloudStatus('unsaved', lastError);
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushToServer, RETRY_DELAY);
}

function markSaved() {
  lastError = '';
  setCloudStatus('saved');
}

function showNotConnected() {
  if (lastError && navigator.onLine) setCloudStatus('unsaved', lastError);
  else setCloudStatus('offline');
}

function restartConnection() {
  db.disableNetwork().then(() => db.enableNetwork()).catch(() => {});
}

// Sends only the tasks that are newer here than in the last copy confirmed by
// the server; every other task in the cloud is left alone. It uses the
// connection that already delivers updates. (A transaction needs separate
// requests, and when one of those got no answer it blocked all saving.)
// While offline nothing is sent: on reconnecting, the server's copy is merged
// in first, so an old offline edit can't overwrite a newer one.
let serverTasks = null;  // last copy confirmed by the server; null while offline
let inflight = null;     // a write that has not been confirmed yet
let pushId = 0;          // only the newest attempt may report its result

function sendChanges() {
  const known = inflight ? { ...serverTasks, ...inflight.sent } : serverTasks;
  if (inflight && !needsUpload(tasksMap, known)) return inflight.done;
  const sent = {};
  Object.keys(tasksMap).forEach(id => {
    if (!serverTasks[id] || tasksMap[id].modifiedAt > serverTasks[id].modifiedAt) sent[id] = { ...tasksMap[id] };
  });
  // Never send an empty map: a merge would take it as "replace all tasks with none".
  if (!Object.keys(sent).length) return Promise.resolve();
  const write = { sent };
  write.done = listDocRef.set({ tasks: sent, updatedAt: Date.now() }, { merge: true })
    .finally(() => { if (inflight === write) inflight = null; });
  inflight = write;
  return write.done;
}

async function pushToServer() {
  clearTimeout(pushTimer);
  pushTimer = null;
  if (!user) return;
  if (!serverTasks) {
    showNotConnected();
    if (lastError) {
      restartConnection();
      pushTimer = setTimeout(pushToServer, RETRY_DELAY);
    }
    return;
  }
  const id = ++pushId;
  setCloudStatus('saving');
  try {
    await withTimeout(sendChanges(), SAVE_TIMEOUT);
  } catch (err) {
    if (id !== pushId) return;
    onCloudError(err);
    // No answer: restart the connection so the waiting write is sent again.
    if (err.code === 'app/timeout') restartConnection();
    return;
  }
  if (user && id === pushId) markSaved();
}

function subscribeToServer() {
  // includeMetadataChanges: also fires on reconnecting after being offline,
  // which is when tasks added offline need uploading.
  unsubscribe = listDocRef.onSnapshot({ includeMetadataChanges: true }, snap => {
    const fresh = !snap.metadata.fromCache;
    // A copy that still holds our own unconfirmed write proves nothing yet.
    const pending = snap.metadata.hasPendingWrites;
    if (!fresh) serverTasks = null;
    else if (!pending) serverTasks = (snap.exists && snap.data().tasks) || {};
    if (!snap.exists) {
      // Nothing on the server yet — seed it, but only once we're sure this
      // isn't just a stale local guess before the first real read landed.
      if (fresh) schedulePush();
      else showNotConnected();
      return;
    }

    const remote = snap.data().tasks || {};
    tasksMap = mergeTaskMaps(tasksMap, remote);
    applyMigration(tasksMap, todayKey());
    saveLocalTasks(tasksMap);
    data = deriveDayBuckets(tasksMap);
    render();

    if (!fresh) showNotConnected();
    else if (needsUpload(tasksMap, remote)) schedulePush();
    else if (!pending) markSaved();
  }, onCloudError);
}

// ---------- sign-in ----------
const cloudBtn = document.getElementById('cloudBtn');
const signDialog = document.getElementById('signDialog');
const signForm = document.getElementById('signForm');
const signedIn = document.getElementById('signedIn');
const signEmail = document.getElementById('signEmail');
const signPassword = document.getElementById('signPassword');
const signError = document.getElementById('signError');
const signSubmit = document.getElementById('signSubmit');
const signedInTitle = document.getElementById('signedInTitle');
const signedInStatus = document.getElementById('signedInStatus');
const SIGN_IN_TIMEOUT = 20000;

const CLOUD_TEXT = {
  unavailable: 'Saved on this device only',
  signedout: 'Saved on this device only · Sign in',
  checking: 'Checking sign-in…',
  connecting: 'Signed in · checking your list…',
  saving: 'Saving to cloud…',
  saved: 'Saved to cloud',
  offline: 'Offline · will save to cloud later',
  unsaved: 'Not in the cloud yet · will retry',
  denied: 'This account can’t open the list'
};
function setCloudStatus(state, reason) {
  cloudBtn.textContent = CLOUD_TEXT[state];
  cloudBtn.dataset.state = state;
  signedInStatus.textContent = CLOUD_TEXT[state] + (reason ? ` (reason: ${reason})` : '');
  signedInStatus.dataset.state = state;
}

// "Network failed" can mean no internet, or a VPN, ad blocker or network that
// blocks only Google's sign-in server. Check which before blaming the internet.
async function networkMessage() {
  if (!navigator.onLine) return 'Your phone is offline. Try again when connected.';
  try {
    await withTimeout(fetch('https://identitytoolkit.googleapis.com/', { mode: 'no-cors', cache: 'no-store' }), 8000);
    return 'Sign-in took too long. Your internet is fine; please try again.';
  } catch {
    return 'This connection can’t reach Google’s sign-in server. Turn off any VPN or ad blocker, or switch between Wi-Fi and mobile data.';
  }
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject({ code: 'app/timeout' }), ms);
  })]).finally(() => clearTimeout(timer));
}

function signInMessage(code) {
  if (code === 'auth/network-request-failed' || code === 'app/timeout') return networkMessage();
  if (code === 'auth/too-many-requests') return 'Too many tries. Wait a few minutes.';
  if (/credential|password|user-not-found|invalid-email|user-disabled/.test(code)) return 'Wrong email or password.';
  return 'Could not sign in. ' + code;
}

function showSignPanel() {
  signForm.hidden = !!user;
  signedIn.hidden = !user;
  document.getElementById('signedInAs').textContent = user ? user.email : '';
}

cloudBtn.addEventListener('click', () => {
  if (!auth) return;
  signedInTitle.textContent = 'You are signed in';
  signError.textContent = '';
  showSignPanel();
  if (user && cloudBtn.dataset.state === 'unsaved') pushToServer(); // try again now
  signDialog.showModal();
});
document.querySelectorAll('.sign-close').forEach(b =>
  b.addEventListener('click', () => signDialog.close()));

signForm.addEventListener('submit', async e => {
  e.preventDefault();
  signSubmit.disabled = true;
  signSubmit.textContent = 'Signing in…';
  signError.textContent = '';
  try {
    const result = await withTimeout(
      auth.signInWithEmailAndPassword(signEmail.value.trim(), signPassword.value), SIGN_IN_TIMEOUT);
    signPassword.value = '';
    signedInTitle.textContent = '✓ Signed in';
    onUser(result.user);
  } catch (err) {
    // The password is kept, so a failed try can be corrected and repeated.
    signError.textContent = await signInMessage(err.code || '');
  } finally {
    signSubmit.disabled = false;
    signSubmit.textContent = 'Sign in';
  }
});

// Signing out stops cloud saving. Tasks on this device are kept.
document.getElementById('signOut').addEventListener('click', () => {
  signDialog.close();
  auth.signOut();
});

function startCloud() {
  if (!auth) { setCloudStatus('unavailable'); return; }
  setCloudStatus('checking');
  // Never leave the line stuck: offer sign-in if the check doesn't finish.
  const giveUp = setTimeout(() => { if (!user) setCloudStatus('signedout'); }, 5000);
  auth.onAuthStateChanged(u => { clearTimeout(giveUp); onUser(u); });
}

let started = false;
function onUser(u) {
  if (started && (u && u.uid) === (user && user.uid)) return;
  started = true;
  if (unsubscribe) { unsubscribe(); unsubscribe = null; }
  clearTimeout(pushTimer);
  pushTimer = null;
  pushId++;
  serverTasks = null;
  inflight = null;
  lastError = '';
  user = u;
  if (u) {
    setCloudStatus('connecting');
    subscribeToServer();
  } else {
    setCloudStatus('signedout');
  }
  if (signDialog.open) showSignPanel();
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
  updateConfirm();
});

// ---------- add-task pop-up ----------
// Appears above the input whenever there is text (typed or spoken) and the
// mic is not mid-recording. Shows a highlighted preview; tapping it adds.
function updateConfirm() {
  const text = taskInput.value.trim();
  confirmAdd.hidden = !text || listening;
  confirmAdd.classList.toggle('priority', priorityActive);
  confirmText.innerHTML = highlight(text);
}
taskInput.addEventListener('input', updateConfirm);

// ---------- voice input (Web Speech API) ----------
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
let recog = null;
let listening = false;

function startListening() {
  recog = new SpeechRec();
  recog.lang = 'en-IN';
  recog.interimResults = true;
  recog.continuous = false;
  const base = taskInput.value.trim();
  recog.onresult = e => {
    let spoken = '';
    for (const r of e.results) spoken += r[0].transcript;
    taskInput.value = (base ? base + ' ' : '') + spoken.trim();
  };
  recog.onerror = e => {
    if (e.error === 'not-allowed') taskInput.placeholder = 'Mic blocked — allow it in site settings';
    else if (e.error === 'network') taskInput.placeholder = 'Voice needs internet — type instead';
  };
  recog.onend = () => {
    listening = false;
    micBtn.classList.remove('listening');
    updateConfirm();
  };
  listening = true;
  micBtn.classList.add('listening');
  updateConfirm();
  recog.start();
}

function stopListening() {
  if (recog && listening) recog.stop();
}

if (SpeechRec) {
  micBtn.addEventListener('click', () => listening ? stopListening() : startListening());
} else {
  // No speech support: the button falls back to a plain add button.
  micBtn.textContent = '+';
  micBtn.type = 'submit';
  micBtn.setAttribute('aria-label', 'Add task');
}

addForm.addEventListener('submit', e => {
  e.preventDefault();
  stopListening();
  const text = taskInput.value.trim();
  if (!text) return;
  addTask(text, priorityActive);
  taskInput.value = '';
  priorityActive = false;
  priorityToggle.classList.remove('active');
  priorityToggle.setAttribute('aria-pressed', 'false');
  updateConfirm();
});

prevBtn.addEventListener('click', () => { viewingKey = addDays(viewingKey, -1); render(); });
nextBtn.addEventListener('click', () => {
  if (viewingKey < todayKey()) { viewingKey = addDays(viewingKey, 1); render(); }
});

// ---------- boot ----------
render();
startCloud();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then(reg => {
      reg.update();
    }).catch(() => {});
  });
  // Reload once the new service worker actually takes control, so a fresh
  // deploy applies on next open instead of needing a manual reinstall.
  let refreshed = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshed) return;
    // Never wipe something half-typed; the update applies on the next open.
    if (taskInput.value || signDialog.open) return;
    refreshed = true;
    window.location.reload();
  });
}
