
/* Soraphine Anime Tracker v4 */
const API = 'https://graphql.anilist.co';
const STORE = 'soraphine-anime-tracker-v1';
const QUEUE_KEY = 'soraphine-random-queue-v3';
const MEDIA_FIELDS = 'id title{romaji english userPreferred} coverImage{large extraLarge} format seasonYear startDate{year} episodes genres averageScore';
const STATUS_TEXT = {
  watched: 'Đã thêm vào Đã xem',
  unwatched: 'Đã lưu vào Chưa xem',
  never: 'Sẽ không random bộ này nữa'
};
const REL_LABEL = {
  PREQUEL: 'Phần trước', SEQUEL: 'Phần sau', SIDE_STORY: 'Ngoại truyện',
  SPIN_OFF: 'Spin-off', ALTERNATIVE: 'Bản khác', PARENT: 'Bản gốc'
};
const REL_FOLLOW = new Set(Object.keys(REL_LABEL));

const $ = id => document.getElementById(id);
function readJSON(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v && typeof v === 'object' ? v : fallback; }
  catch { return fallback; }
}
let db = readJSON(STORE, { items: {}, lastRandom: null });
db.items = db.items || {};
let queue = readJSON(QUEUE_KEY, []);
if (!Array.isArray(queue)) queue = [];

let current = null;
let filter = 'unwatched';
let busy = false;
let locked = false;
let filling = null;
let relState = null;
let rateState = null;
let searchResults = [], searchTimer = null, searchSeq = 0;

/* ---------- tiện ích ---------- */
function saveDb() { try { localStorage.setItem(STORE, JSON.stringify(db)); } catch {} }
function saveQueue() { try { localStorage.setItem(QUEUE_KEY, JSON.stringify(queue)); } catch {} }
function persist() { saveDb(); renderAll(); }
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 2300);
}
function esc(s = '') {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function titleOf(a) { return a.title?.userPreferred || a.title?.english || a.title?.romaji || 'Unknown anime'; }
function normalize(a) {
  return {
    id: a.id, title: titleOf(a), romaji: a.title?.romaji || '',
    image: a.coverImage?.large || a.coverImage?.extraLarge || '',
    imageXL: a.coverImage?.extraLarge || a.coverImage?.large || '',
    format: a.format || 'UNKNOWN', year: a.seasonYear || a.startDate?.year || '—',
    episodes: a.episodes ?? '—', genres: a.genres || [], score: a.averageScore || null
  };
}
function slim(a) {
  return { id: a.id, title: a.title, romaji: a.romaji, image: a.image, format: a.format, year: a.year, episodes: a.episodes, genres: a.genres || [], score: a.score || null };
}
function statusOf(id) { return db.items[id]?.status || null; }
function isExcluded(id) { const s = statusOf(id); return s === 'watched' || s === 'never'; }

async function gql(query, variables = {}) {
  let r;
  try {
    r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' }, body: JSON.stringify({ query, variables }) });
  } catch { throw new Error('Không kết nối được AniList. Kiểm tra mạng nhé.'); }
  let j = {};
  try { j = await r.json(); } catch {}
  if (r.status === 429) throw new Error('AniList đang giới hạn tốc độ. Đợi vài giây rồi thử lại.');
  if (j.errors?.length) throw new Error('AniList: ' + j.errors[0].message);
  if (!r.ok) throw new Error('AniList API gặp lỗi HTTP ' + r.status + '. Thử lại sau nhé.');
  if (!j.data) throw new Error('AniList không trả về dữ liệu hợp lệ. Thử lại sau nhé.');
  return j.data;
}

/* ---------- thay đổi trạng thái ---------- */
function setItem(a, status) {
  const old = db.items[a.id] || {};
  db.items[a.id] = { ...slim(a), ...old, status, rating: status === 'watched' ? (old.rating || null) : null };
  persist();
}
function removeItem(id) { delete db.items[id]; persist(); }
function clearStatus(id) {
  const it = db.items[id]; if (!it) return;
  if (it.favorite) { delete it.status; delete it.rating; persist(); } else removeItem(id);
}
function unfavorite(id) {
  const it = db.items[id]; if (!it) return;
  it.favorite = false; delete it.favAt;
  if (!it.status) delete db.items[id];
  persist(); toast('Đã bỏ khỏi Yêu thích');
}
function toggleFavorite(a) {
  if (db.items[a.id]?.favorite) { unfavorite(a.id); return; }
  const old = db.items[a.id] || {};
  db.items[a.id] = { ...slim(a), ...old, favorite: true, favAt: Date.now() };
  persist(); toast('Đã thêm vào Yêu thích');
}
function updateFavBtn() {
  const b = $('favBtn'); if (!b || !current) return;
  const on = !!db.items[current.id]?.favorite;
  b.classList.toggle('on', on); b.textContent = on ? '★' : '☆';
}
function toggleStatus(a, status) {
  if (statusOf(a.id) === status) clearStatus(a.id); else setItem(a, status);
}
function setStatus(id, status) {
  const it = db.items[id]; if (!it) return;
  it.status = status;
  if (status !== 'watched') it.rating = null;
  persist();
  toast(status === 'watched' ? 'Đã chuyển sang Đã xem' : status === 'never' ? 'Đã chuyển sang Không xem' : 'Đã chuyển sang Chưa xem');
}

/* ---------- random ---------- */
function preloadImages() { queue.slice(0, 3).forEach(a => { const src = a.imageXL || a.image; if (src) { const i = new Image(); i.src = src; } }); }
function refill(minimum = 50) {
  if (filling) return filling;
  filling = (async () => {
    try {
      for (let i = 0; i < 3 && queue.length < minimum; i++) {
        const page = Math.floor(Math.random() * 100) + 1;
        const data = await gql(`query($page:Int){Page(page:$page,perPage:50){media(type:ANIME,sort:POPULARITY_DESC,isAdult:false){${MEDIA_FIELDS}}}}`, { page });
        const have = new Set(queue.map(a => a.id));
        const batch = shuffle(data.Page.media.map(normalize)).filter(a => !isExcluded(a.id) && !have.has(a.id));
        queue.push(...batch);
        saveQueue(); preloadImages();
      }
    } finally { filling = null; }
  })();
  return filling;
}
function cleanQueue() {
  queue = queue.filter(a => !isExcluded(a.id) && String(a.id) !== String(db.lastRandom));
}
function setRandomLoading(on) {
  $('randomBtn').disabled = on;
  $('randomBtn').innerHTML = on ? 'ĐANG TÌM ANIME...' : '<span>✦</span> RANDOM ANIME';
}
async function nextRandom() {
  if (busy) return;
  busy = true; setRandomLoading(true);
  try {
    cleanQueue();
    if (!queue.length) { await refill(1); cleanQueue(); }
    if (!queue.length) throw new Error('Không tìm được anime mới. Thử lại nhé.');
    const chosen = queue.shift(); saveQueue();
    current = chosen; db.lastRandom = chosen.id; saveDb();
    showCurrent(chosen);
    preloadImages();
    if (queue.length < 25) refill().catch(() => {});
  } catch (e) { toast(e.message || 'Không thể kết nối AniList.'); }
  finally { busy = false; setRandomLoading(false); }
}
function showCurrent(a) {
  const saved = statusOf(a.id);
  const savedText = saved === 'unwatched' ? 'Chưa xem' : saved === 'watched' ? 'Đã xem' : 'Không xem';
  $('randomStage').innerHTML = `<article class="anime-feature"><div class="cover-wrap"><img src="${esc(a.imageXL || a.image)}" alt="Poster ${esc(a.title)}"><button class="fav-btn" id="favBtn" aria-label="Yêu thích">☆</button></div><div class="feature-info"><h2>${esc(a.title)}</h2>${a.romaji && a.romaji !== a.title ? `<div class="native-title">${esc(a.romaji)}</div>` : ''}<div class="chips">${a.genres.slice(0, 3).map(g => `<span class="chip">${esc(g)}</span>`).join('')}${saved ? `<span class="chip saved">Đang ở: ${savedText}</span>` : ''}</div><div class="feature-meta">${esc(a.format)} · ${esc(a.year)} · ${esc(a.episodes)} tập${a.score ? ' · AniList ' + (a.score / 10).toFixed(1) + '/10' : ''}</div></div></article>`;
  updateFavBtn();
  $('resultActions').classList.remove('hidden');
  $('randomNote').textContent = 'Chọn trạng thái xong, app sẽ tự random bộ tiếp theo.';
}
function setActionsDisabled(on) {
  ['unwatchedBtn', 'watchedBtn', 'neverBtn'].forEach(id => $(id).disabled = on);
}
async function pick(status) {
  if (!current || locked || busy) return;
  locked = true; setActionsDisabled(true);
  const a = current;
  setItem(a, status);
  toast(STATUS_TEXT[status]);
  if (status === 'watched') {
    let rateList = [a];
    try {
      $('randomNote').textContent = 'Đang kiểm tra các mùa / phần liên quan...';
      const rel = await getRelated(a.id);
      if (rel.some(r => !statusOf(r.id))) {
        const before = new Set(rel.filter(r => statusOf(r.id) === 'watched').map(r => r.id));
        await openRelated(a, rel);
        rateList = [a, ...rel.filter(r => statusOf(r.id) === 'watched' && !before.has(r.id))];
      }
    } catch {}
    await openRatings(rateList, true);
  }
  locked = false; setActionsDisabled(false);
  $('randomNote').textContent = 'Chọn trạng thái xong, app sẽ tự random bộ tiếp theo.';
  await nextRandom();
}

/* ---------- các mùa / OVA / spin-off ---------- */
const RELATED_QUERY = `query($ids:[Int]){Page(page:1,perPage:50){media(id_in:$ids,type:ANIME){id relations{edges{relationType(version:2) node{id type format status isAdult title{romaji english userPreferred} coverImage{large} seasonYear startDate{year} episodes}}}}}}`;
const relCache = new Map();
function getRelated(id) {
  if (!relCache.has(id)) {
    if (relCache.size > 60) relCache.delete(relCache.keys().next().value);
    relCache.set(id, fetchRelated(id).catch(e => { relCache.delete(id); throw e; }));
  }
  return relCache.get(id);
}
async function fetchRelated(rootId) {
  const found = new Map(), visited = new Set([rootId]);
  let frontier = [rootId];
  for (let depth = 0; depth < 4 && frontier.length && found.size < 30; depth++) {
    const data = await gql(RELATED_QUERY, { ids: frontier });
    const next = [];
    for (const m of data.Page.media) {
      for (const e of (m.relations?.edges || [])) {
        const n = e.node;
        if (!REL_FOLLOW.has(e.relationType) || !n || n.type !== 'ANIME' || n.isAdult || n.format === 'MUSIC' || visited.has(n.id)) continue;
        visited.add(n.id);
        found.set(n.id, { ...normalize(n), rel: e.relationType, upcoming: n.status === 'NOT_YET_RELEASED' });
        next.push(n.id);
      }
    }
    frontier = next.slice(0, 50);
  }
  const y = a => (typeof a.year === 'number' ? a.year : 9999);
  return [...found.values()].sort((a, b) => y(a) - y(b) || a.id - b.id);
}
function openRelated(origin, rel) {
  return new Promise(resolve => {
    relState = { origin, rel, resolve };
    $('relTitle').textContent = origin.title;
    $('relSub').textContent = `Có ${rel.length} phần liên quan (mùa, OVA, movie, spin-off). Chọn trạng thái cho từng phần hoặc áp dụng cho tất cả.`;
    renderRelated();
    $('relatedModal').classList.add('open');
    $('relatedModal').querySelector('.sheet').scrollTop = 0;
  });
}
function closeRelated() {
  $('relatedModal').classList.remove('open');
  const s = relState; relState = null;
  if (s) s.resolve();
}
function statusButtons(id) {
  const st = statusOf(id);
  return `<div class="status-btns">${[['unwatched', 'Chưa xem'], ['watched', 'Đã xem'], ['never', 'Không xem']].map(([k, t]) => `<button class="st-btn ${k}${st === k ? ' active' : ''}" data-id="${id}" data-st="${k}">${t}</button>`).join('')}</div>`;
}
function renderRelated() {
  if (!relState) return;
  $('relList').innerHTML = relState.rel.map(r => `<div class="rel-item"><div class="result-top"><img src="${esc(r.image)}" alt="" loading="lazy"><div><strong>${esc(r.title)}</strong><small>${esc(r.format)} · ${esc(r.year)} · ${esc(r.episodes)} tập${r.upcoming ? ' · Sắp chiếu' : ''}</small><br><span class="rel-tag">${esc(REL_LABEL[r.rel] || r.rel)}</span></div></div>${statusButtons(r.id)}</div>`).join('');
}

/* ---------- Thư viện ---------- */
function renderLibrary() {
  const all = Object.values(db.items);
  const q = $('librarySearch').value.toLowerCase();
  const items = all.filter(x => x.status === filter).filter(x => (x.title + ' ' + (x.romaji || '')).toLowerCase().includes(q));
  $('unwatchedCount').textContent = all.filter(x => x.status === 'unwatched').length;
  $('watchedCount').textContent = all.filter(x => x.status === 'watched').length;
  $('neverCount').textContent = all.filter(x => x.status === 'never').length;

  const actions = a => {
    if (a.status === 'unwatched') return `<button class="mark-watched" data-action="watched" data-id="${a.id}">✓ Đã xem</button><button class="mark-never" data-action="never" data-id="${a.id}">⊘ Không xem</button>`;
    if (a.status === 'watched') return `<button data-action="unwatched" data-id="${a.id}">↶ Chưa xem</button><button class="rate-btn" data-action="rate" data-id="${a.id}">★ Chấm điểm</button>`;
    return `<button class="mark-watched" data-action="watched" data-id="${a.id}">✓ Đã xem</button><button data-action="unwatched" data-id="${a.id}">↶ Chưa xem</button>`;
  };

  $('libraryGrid').innerHTML = items.map(a => `<article class="anime-card">
    <div class="cover-wrap">
      <img src="${esc(a.image)}" alt="" loading="lazy">
      <button class="fav-btn ${a.favorite ? 'on' : ''}" data-fav-id="${a.id}" aria-label="Yêu thích">${a.favorite ? '★' : '☆'}</button>
    </div>
    <div class="anime-card-body">
      <h3>${esc(a.title)}</h3>
      <p>${esc(a.format)} · ${esc(a.year)}</p>
      <div class="card-actions">${actions(a)}</div>
      ${a.rating ? `<p style="margin-top:8px;color:#c4a6ff">★ ${a.rating}/10</p>` : ''}
    </div>
  </article>`).join('');

  $('libraryEmpty').classList.toggle('hidden', items.length !== 0);
}

/* ---------- Tìm kiếm ---------- */
async function runSearch() {
  const q = $('searchInput').value.trim();
  if (q.length < 2) { searchSeq++; searchResults = []; renderSearch(); $('searchNote').textContent = 'Gõ ít nhất 2 ký tự để tìm.'; return; }
  const seq = ++searchSeq;
  $('searchNote').textContent = 'Đang tìm...';
  try {
    const data = await gql(`query($s:String){Page(page:1,perPage:20){media(search:$s,type:ANIME,isAdult:false,sort:SEARCH_MATCH){${MEDIA_FIELDS}}}}`, { s: q });
    if (seq !== searchSeq) return;
    searchResults = data.Page.media.map(normalize);
    $('searchNote').textContent = searchResults.length ? '' : 'Không tìm thấy anime nào. Thử tên khác nhé.';
    renderSearch();
  } catch (e) { if (seq === searchSeq) $('searchNote').textContent = e.message; }
}
function renderSearch() {
  $('searchList').innerHTML = searchResults.map(a => {
    const favorite = !!db.items[a.id]?.favorite;
    return `<div class="result-row">
      <div class="result-top">
        <img src="${esc(a.image)}" alt="" loading="lazy">
        <div>
          <strong>${esc(a.title)}</strong>
          <small>${esc(a.format)} · ${esc(a.year)} · ${esc(a.episodes)} tập</small>
        </div>
        <button class="fav-remove" data-fav-id="${a.id}" aria-label="Yêu thích">${favorite ? '★' : '☆'}</button>
      </div>
      ${statusButtons(a.id)}
    </div>`;
  }).join('');
}

/* ---------- Đánh giá / Thống kê ---------- */
function openRatings(list, next = false) {
  return new Promise(resolve => {
    rateState = { list: list.map(a => ({ id: a.id, title: a.title, image: a.image, format: a.format, year: a.year })), resolve };
    $('rateTitle').textContent = list.length > 1 ? 'Chấm điểm các phần vừa xem' : 'Chấm điểm';
    $('rateDone').textContent = next ? 'XONG · RANDOM TIẾP' : 'XONG';
    renderRateModal();
    $('rateModal').classList.add('open');
    $('rateModal').querySelector('.sheet').scrollTop = 0;
  });
}
function closeRatings() {
  $('rateModal').classList.remove('open');
  const s = rateState; rateState = null;
  if (s) s.resolve();
}
function renderRateModal() {
  if (!rateState) return;
  $('rateList').innerHTML = rateState.list.map(a => {
    const r = db.items[a.id]?.rating || 0;
    const chips = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `<button class="score-chip${r === n ? ' active' : ''}" data-id="${a.id}" data-score="${n}">${n}</button>`).join('');
    return `<div class="rate-item"><div class="result-top"><img src="${esc(a.image)}" alt="" loading="lazy"><div><strong>${esc(a.title)}</strong><small>${esc(a.format)} · ${esc(a.year)}</small></div></div><div class="score-row">${chips}</div></div>`;
  }).join('');
}
function renderRatings() {
  const rated = Object.values(db.items).filter(x => x.status === 'watched' && x.rating).sort((a, b) => b.rating - a.rating);
  $('ratedTotal').textContent = rated.length;
  $('averageRating').textContent = rated.length ? (rated.reduce((s, a) => s + a.rating, 0) / rated.length).toFixed(1) : '—';
  $('ratedList').innerHTML = rated.map(a => `<div class="rated-item" data-id="${a.id}"><img src="${esc(a.image)}" alt=""><div><strong>${esc(a.title)}</strong><small>${esc(a.format)} · ${esc(a.year)}</small></div><b>${a.rating}/10</b></div>`).join('');
  $('ratingsEmpty').classList.toggle('hidden', rated.length !== 0);
}
function renderStats() {
  const all = Object.values(db.items).filter(a => a.status);
  const watched = all.filter(a => a.status === 'watched'), unwatched = all.filter(a => a.status === 'unwatched'), never = all.filter(a => a.status === 'never');
  const rated = watched.filter(a => a.rating);
  const avg = rated.length ? (rated.reduce((s, a) => s + a.rating, 0) / rated.length).toFixed(1) : '—';
  const base = watched.length + unwatched.length;
  const pct = base ? Math.round(watched.length / base * 100) : 0;
  $('statTotal').textContent = all.length; $('statWatched').textContent = watched.length;
  $('statUnwatched').textContent = unwatched.length; $('statNever').textContent = never.length;
  $('statAverage').textContent = avg; $('progressLabel').textContent = pct + '%'; $('progressBar').style.width = pct + '%';
}

/* ---------- Yêu thích ---------- */
function favoriteStatusButtons(id) {
  const st = statusOf(id);
  return `<div class="status-btns">
    <button class="st-btn unwatched${st === 'unwatched' ? ' active' : ''}" data-id="${id}" data-st="unwatched">Chưa xem</button>
    <button class="st-btn watched${st === 'watched' ? ' active' : ''}" data-id="${id}" data-st="watched">Đã xem</button>
  </div>`;
}
function renderFavorites() {
  const favs = Object.values(db.items).filter(x => x.favorite).sort((a, b) => (b.favAt || 0) - (a.favAt || 0));
  $('favCount').textContent = favs.length;
  $('favList').innerHTML = favs.map(a => `<div class="result-row">
    <div class="result-top">
      <img src="${esc(a.image)}" alt="" loading="lazy">
      <div>
        <strong>${esc(a.title)}</strong>
        <small>${esc(a.format)} · ${esc(a.year)}</small>
      </div>
      <button class="fav-remove" data-unfav="${a.id}" aria-label="Bỏ yêu thích">★</button>
    </div>
    ${favoriteStatusButtons(a.id)}
  </div>`).join('');
  $('favEmpty').classList.toggle('hidden', favs.length !== 0);
}
function renderAll() {
  renderLibrary(); renderRatings(); renderStats(); renderSearch(); renderRelated(); renderRateModal(); renderFavorites(); updateFavBtn();
}

/* ---------- điều hướng & sự kiện ---------- */
function switchView(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
  document.querySelectorAll('.nav-item, .drawer-item').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  if (name === 'library') renderLibrary();
  window.scrollTo(0, 0);
}
function openDrawer() { $('drawer').classList.add('open'); $('drawerBackdrop').classList.add('open'); }
function closeDrawer() { $('drawer').classList.remove('open'); $('drawerBackdrop').classList.remove('open'); }
document.querySelectorAll('.nav-item, .drawer-item').forEach(b => b.addEventListener('click', () => { switchView(b.dataset.view); closeDrawer(); }));
$('menuBtn').addEventListener('click', openDrawer);
$('drawerBackdrop').addEventListener('click', closeDrawer);

$('randomStage').addEventListener('click', e => {
  if (e.target.closest('#favBtn') && current) toggleFavorite(current);
});

$('favList').addEventListener('click', e => {
  const u = e.target.closest('button[data-unfav]');
  if (u) { unfavorite(u.dataset.unfav); return; }
  const b = e.target.closest('button[data-st]');
  if (!b) return;
  const it = db.items[b.dataset.id];
  if (it) toggleStatus(it, b.dataset.st);
});

document.querySelectorAll('.segment').forEach(b => b.addEventListener('click', () => {
  filter = b.dataset.filter;
  document.querySelectorAll('.segment').forEach(x => x.classList.toggle('active', x === b));
  renderLibrary();
}));

$('randomBtn').addEventListener('click', nextRandom);
$('refreshBtn').addEventListener('click', () => { switchView('random'); nextRandom(); });
$('watchedBtn').addEventListener('click', () => pick('watched'));
$('unwatchedBtn').addEventListener('click', () => pick('unwatched'));
$('neverBtn').addEventListener('click', () => pick('never'));
$('librarySearch').addEventListener('input', renderLibrary);

$('libraryGrid').addEventListener('click', e => {
  const fav = e.target.closest('button[data-fav-id]');
  if (fav) {
    const a = db.items[fav.dataset.favId];
    if (a) toggleFavorite(a);
    return;
  }

  const b = e.target.closest('button[data-action]');
  if (!b) return;
  if (b.dataset.action === 'rate') openRatings([db.items[b.dataset.id]]);
  else setStatus(b.dataset.id, b.dataset.action);
});

$('searchInput').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 400);
});

$('searchList').addEventListener('click', e => {
  const fav = e.target.closest('button[data-fav-id]');
  if (fav) {
    const a = searchResults.find(x => String(x.id) === fav.dataset.favId);
    if (a) toggleFavorite(a);
    return;
  }

  const b = e.target.closest('button[data-st]');
  if (!b) return;
  const a = searchResults.find(x => String(x.id) === b.dataset.id);
  if (a) toggleStatus(a, b.dataset.st);
});

$('relList').addEventListener('click', e => {
  const b = e.target.closest('button[data-st]');
  if (!b || !relState) return;
  const a = relState.rel.find(x => String(x.id) === b.dataset.id);
  if (a) toggleStatus(a, b.dataset.st);
});

document.querySelectorAll('[data-bulk]').forEach(b => b.addEventListener('click', () => {
  if (!relState) return;
  relState.rel.forEach(a => {
    const old = db.items[a.id] || {};
    db.items[a.id] = { ...slim(a), ...old, status: b.dataset.bulk, rating: b.dataset.bulk === 'watched' ? (old.rating || null) : null };
  });
  persist();
}));

$('relDone').addEventListener('click', closeRelated);
$('relatedModal').addEventListener('click', e => { if (e.target === $('relatedModal')) closeRelated(); });

$('ratedList').addEventListener('click', e => {
  const r = e.target.closest('.rated-item');
  if (r && db.items[r.dataset.id]) openRatings([db.items[r.dataset.id]]);
});

$('rateList').addEventListener('click', e => {
  const b = e.target.closest('button[data-score]');
  if (!b) return;
  const it = db.items[b.dataset.id];
  if (!it || it.status !== 'watched') return;
  const n = Number(b.dataset.score);
  it.rating = it.rating === n ? null : n;
  persist();
});

$('rateDone').addEventListener('click', closeRatings);
$('rateModal').addEventListener('click', e => { if (e.target === $('rateModal')) closeRatings(); });

$('exportBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'soraphine-anime-backup.json';
  a.click();
  URL.revokeObjectURL(a.href);
  toast('Đã xuất bản sao lưu');
});

/* ---------- khởi động ---------- */
renderAll();
cleanQueue(); saveQueue();
if (queue.length < 30) refill().catch(() => {});
else preloadImages();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
