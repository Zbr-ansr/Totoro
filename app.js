// ---------- storage ----------
const STORAGE_KEY = 'dailyTodoData';

function loadData() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; }
  catch { return {}; }
}
function saveData(data) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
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
function migrate(data) {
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

// ---------- app state ----------
let data = migrate(loadData());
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
    const diff = tierOf(a, viewingKey) - tierOf(b, viewingKey);
    return diff !== 0 ? diff : a.createdAt - b.createdAt;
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

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
