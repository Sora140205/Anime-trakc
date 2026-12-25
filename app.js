/* Soraphine Anime Tracker v3 */
const API = 'https://graphql.anilist.co';
const STORE = 'soraphine-anime-tracker-v1';      // giữ nguyên key để không mất dữ liệu cũ
const QUEUE_KEY = 'soraphine-random-queue-v3';   // hàng đợi random tải trước
const MEDIA_FIELDS = 'id title{romaji english userPreferred} coverImage{large extraLarge} format seasonYear startDate{year month day} episodes genres averageScore';
const STATUS_TEXT = {
  watching: 'Đã lưu vào Đang xem',
  watched: 'Đã thêm vào Đã xem',
  unwatched: 'Đã lưu vào Định xem',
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
db.franchises = db.franchises || {};
function normalizeSettings(x) {
  const out = { autoNext: true, seasonPopup: true, ratingPopup: true, titleLang: 'romaji', ...(x || {}) };
  const f = (x && x.filter) || {};
  out.librarySort = { unwatched: 'recent', watching: 'recent', watched: 'recent', never: 'recent', ...((x && x.librarySort) || {}) };
  const ss = (x && x.seasonSel) || {}, now = new Date(), mo = now.getMonth() + 1;
  out.seasonSel = {
    season: ['winter', 'spring', 'summer', 'fall'].includes(ss.season) ? ss.season : (mo <= 3 ? 'winter' : mo <= 6 ? 'spring' : mo <= 9 ? 'summer' : 'fall'),
    year: Number.isInteger(ss.year) && ss.year >= 1950 && ss.year <= 2100 ? ss.year : now.getFullYear(),
    format: ['all', 'TV', 'MOVIE', 'ONA', 'OVA'].includes(ss.format) ? ss.format : 'all',
    sort: ['popular', 'score', 'date'].includes(ss.sort) ? ss.sort : 'popular'
  };
  out.libraryGenres = Array.isArray(x && x.libraryGenres) ? x.libraryGenres.filter(g => typeof g === 'string') : [];
  out.filter = { formats: Array.isArray(f.formats) ? f.formats : [], genres: Array.isArray(f.genres) ? f.genres : [], yearFrom: Number(f.yearFrom) || 0, yearTo: Number(f.yearTo) || 0 };
  return out;
}
db.settings = normalizeSettings(db.settings);
let queue = readJSON(QUEUE_KEY, []);
if (!Array.isArray(queue)) queue = [];

let current = null;          // anime đang hiện ở tab Random
let filter = 'unwatched';    // tab đang chọn trong Thư viện
let busy = false;            // đang random
let locked = false;          // đang xử lý sau khi bấm trạng thái
let lastAction = null, undoTimer = null;
let filterVer = 0, poolPages = { key: '', lastPage: 100 }, fDraft = null;
let filling = null;          // promise tải thêm hàng đợi
let relState = null;         // popup nhiều mùa đang mở
let rateState = null;        // popup chấm điểm đang mở
let searchResults = [], searchTimer = null, searchSeq = 0;

/* ---------- tiện ích ---------- */
function saveDb() { try { localStorage.setItem(STORE, JSON.stringify(db)); } catch {} }
function saveQueue() { try { localStorage.setItem(QUEUE_KEY, JSON.stringify(queue)); } catch {} }
function persist() { pruneFranchises(); saveDb(); renderAll(); scheduleGrouping(); }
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
function T(x) { // tên hiển thị theo cài đặt (Romaji / Tiếng Anh)
  if (!x) return '';
  return (db.settings.titleLang === 'english' && x.titleEn) ? x.titleEn : (x.romaji || x.title || '');
}
function titleOf(a) { return a.title?.userPreferred || a.title?.english || a.title?.romaji || 'Unknown anime'; }
function dateKey(d) { return d?.year ? d.year * 10000 + (d.month || 1) * 100 + (d.day || 1) : 99999999; }
function normalize(a) {
  return {
    id: a.id, title: titleOf(a), romaji: a.title?.romaji || '', titleEn: a.title?.english || '',
    image: a.coverImage?.large || a.coverImage?.extraLarge || '',
    imageXL: a.coverImage?.extraLarge || a.coverImage?.large || '',
    format: a.format || 'UNKNOWN', year: a.seasonYear || a.startDate?.year || '—', startKey: dateKey(a.startDate),
    episodes: a.episodes ?? '—', genres: a.genres || [], score: a.averageScore || null
  };
}
function slim(a) {
  return { id: a.id, title: a.title, romaji: a.romaji, titleEn: a.titleEn, image: a.image, format: a.format, year: a.year, startKey: a.startKey, episodes: a.episodes, genres: a.genres || [], score: a.score || null };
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
  db.items[a.id] = { ...slim(a), ...old, status, statusAt: old.status === status && old.statusAt ? old.statusAt : Date.now(), rating: status === 'watched' ? (old.rating || null) : null };
  persist();
}
function removeItem(id) { delete db.items[id]; persist(); }
function clearStatus(id) { // bỏ trạng thái nhưng giữ Yêu thích
  const it = db.items[id]; if (!it) return;
  if (it.favorite) { delete it.status; delete it.rating; persist(); } else removeItem(id);
}
function removeFromLibrary(ids) {
  let n = 0;
  for (const id of ids) {
    const it = db.items[id]; if (!it) continue; n++;
    if (it.favorite) { delete it.status; delete it.rating; delete it.progress; delete it.statusAt; delete it.progressAt; } // vẫn giữ trong Yêu thích
    else delete db.items[id];
  }
  persist(); toast(n > 1 ? `Đã xóa ${n} phần khỏi thư viện` : 'Đã xóa khỏi thư viện');
}
function confirmDelete(ids, label) {
  ids = ids.filter(id => db.items[id]); if (!ids.length) return;
  const fav = ids.some(id => db.items[id].favorite);
  askConfirm({
    title: 'Xóa khỏi thư viện?',
    text: `${ids.length > 1 ? `Xóa ${ids.length} phần của "${label}"` : `Xóa "${label}"`} khỏi thư viện, kèm điểm và tiến độ đã lưu.${fav ? ' Bộ yêu thích vẫn nằm trong danh sách Yêu thích.' : ''}`,
    ok: 'Xóa', danger: true, onOk: () => removeFromLibrary(ids)
  });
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
function totalEps(a) { const n = Number(a && a.episodes); return Number.isFinite(n) && n > 0 ? n : null; }
let epState = null;
function askEpisode(a, { initial = 1, edit = false } = {}) { // trả về số tập, {switch: trạng thái} hoặc null nếu hủy
  return new Promise(resolve => {
    const total = totalEps(a);
    epState = { a, total, resolve };
    $('epTitle').textContent = T(a);
    $('epSub').textContent = edit ? 'Cập nhật tập đang xem' : 'Đang ở tập mấy?';
    $('epInput').value = String(Math.max(0, total ? Math.min(initial, total) : initial));
    $('epTotal').textContent = total ? `/ ${total} tập` : 'tập';
    $('epSwitch').classList.toggle('hidden', !edit);
    $('epModal').classList.add('open');
  });
}
function closeEp(val) { $('epModal').classList.remove('open'); const st = epState; epState = null; if (st) st.resolve(val); }
function epValue() {
  let n = parseInt($('epInput').value, 10); if (!Number.isFinite(n) || n < 0) n = 0;
  return epState && epState.total ? Math.min(n, epState.total) : n;
}
function completeWatching(a, total) { // xem hết tập cuối: chuyển sang Đã xem và mời chấm điểm
  setItem(a, 'watched'); if (total) db.items[a.id].progress = total; persist();
  toast('Hoàn thành! Đã chuyển sang Đã xem');
  if (db.settings.ratingPopup) openRatings([db.items[a.id]], false);
}
function applyProgress(a, n) {
  const total = totalEps(a);
  if (total && n >= total) { completeWatching(a, total); return; }
  setItem(a, 'watching'); db.items[a.id].progress = n; db.items[a.id].progressAt = Date.now(); persist();
  toast(`Đang xem · Tập ${n}${total ? '/' + total : ''}`);
}
function plusEpisode(id) {
  const it = db.items[id]; if (!it) return;
  applyProgress(it, (it.progress || 0) + 1);
}
async function editEpisode(id) {
  const it = db.items[id]; if (!it) return;
  const r = await askEpisode(it, { initial: it.progress || 0, edit: true });
  if (r === null) return;
  if (typeof r === 'object') setStatus(id, r.switch); else applyProgress(it, r);
}
function toggleStatus(a, status, { rate = true } = {}) {
  if (status === 'watching' && statusOf(a.id) !== 'watching') {
    askEpisode(a, { initial: db.items[a.id]?.progress ?? 1 }).then(r => { if (typeof r === 'number') applyProgress(a, r); });
    return;
  }
  if (statusOf(a.id) === status) { clearStatus(a.id); return; }
  setItem(a, status);
  if (status === 'watched' && rate && db.settings.ratingPopup) openRatings([db.items[a.id]], false);
}
function setStatus(id, status) { // dùng trong Thư viện
  const it = db.items[id]; if (!it) return;
  it.status = status; it.statusAt = Date.now();
  if (status !== 'watched') it.rating = null;
  persist();
  toast('Đã chuyển sang ' + STATUS_SHORT[status]);
}

/* ---------- random (có hàng đợi tải trước) ---------- */
function preloadImages() { queue.slice(0, 3).forEach(a => { const src = a.imageXL || a.image; if (src) { const i = new Image(); i.src = src; } }); }
const FORMAT_MAP = { TV: ['TV', 'TV_SHORT'], MOVIE: ['MOVIE'], OVA: ['OVA'], ONA: ['ONA'] };
const FORMAT_LABEL = { TV: 'TV', MOVIE: 'Movie', OVA: 'OVA', ONA: 'ONA' };
const GENRES = ['Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy', 'Horror', 'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller'];
function filterActive() { const f = db.settings.filter; return !!(f.formats.length || f.genres.length || f.yearFrom || f.yearTo); }
function yearOf(a) { return a.startKey && a.startKey < 99999999 ? Math.floor(a.startKey / 10000) : (typeof a.year === 'number' ? a.year : null); }
function matchesFilter(a) {
  const f = db.settings.filter;
  if (f.formats.length && !f.formats.some(k => (FORMAT_MAP[k] || []).includes(a.format))) return false;
  if (f.genres.length && !f.genres.every(g => (a.genres || []).includes(g))) return false;
  const y = yearOf(a);
  if (f.yearFrom && (y === null || y < f.yearFrom)) return false;
  if (f.yearTo && (y === null || y > f.yearTo)) return false;
  return true;
}
function randomArgs() {
  const f = db.settings.filter, p = ['type:ANIME', 'isAdult:false', 'sort:POPULARITY_DESC'];
  if (f.formats.length) p.push(`format_in:[${[...new Set(f.formats.flatMap(k => FORMAT_MAP[k] || []))].join(',')}]`);
  if (f.genres.length) p.push(`genre_in:[${f.genres.map(g => JSON.stringify(g)).join(',')}]`);
  if (f.yearFrom) p.push(`startDate_greater:${(f.yearFrom - 1) * 10000 + 1231}`);
  if (f.yearTo) p.push(`startDate_lesser:${(f.yearTo + 1) * 10000 + 101}`);
  return p.join(',');
}
function refill(minimum = 50) {
  if (filling) return filling;
  const ver = filterVer;
  let p;
  p = (async () => {
    try {
      for (let i = 0; i < 3 && queue.length < minimum; i++) {
        const key = JSON.stringify(db.settings.filter);
        const known = !filterActive() || poolPages.key === key;
        const last = filterActive() ? poolPages.lastPage : 100; // 100 trang x 50 = top 5.000 phổ biến
        const page = known ? Math.floor(Math.random() * last) + 1 : 1;
        const data = await gql(`query($page:Int){Page(page:$page,perPage:50){pageInfo{lastPage}media(${randomArgs()}){${MEDIA_FIELDS}}}}`, { page });
        if (ver !== filterVer) return; // bộ lọc đã đổi trong lúc tải
        if (filterActive() && !known) poolPages = { key, lastPage: Math.max(1, Math.min(100, data.Page.pageInfo?.lastPage || 1)) };
        const have = new Set(queue.map(a => a.id));
        const batch = shuffle(data.Page.media.map(normalize)).filter(a => !isExcluded(a.id) && !have.has(a.id) && matchesFilter(a));
        queue.push(...batch);
        saveQueue(); preloadImages();
      }
    } finally { if (filling === p) filling = null; }
  })();
  filling = p;
  return p;
}
function cleanQueue() {
  queue = queue.filter(a => !isExcluded(a.id) && String(a.id) !== String(db.lastRandom) && matchesFilter(a));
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
    if (!queue.length) throw new Error(filterActive() ? 'Không tìm thấy bộ nào khớp bộ lọc. Thử nới bộ lọc nhé.' : 'Không tìm được anime mới. Thử lại nhé.');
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
  const savedText = saved ? STATUS_SHORT[saved] + (saved === 'watching' ? ` · Tập ${db.items[a.id].progress || 0}${totalEps(a) ? '/' + totalEps(a) : ''}` : '') : '';
  $('randomStage').innerHTML = `<article class="anime-feature"><div class="cover-wrap"><img src="${esc(a.imageXL || a.image)}" alt="Poster ${esc(T(a))}"><button class="fav-btn" id="favBtn" aria-label="Yêu thích">☆</button></div><div class="feature-info"><h2>${esc(T(a))}</h2>${(() => { const alt = db.settings.titleLang === 'english' ? a.romaji : a.titleEn; return alt && alt !== T(a) ? `<div class="native-title">${esc(alt)}</div>` : ''; })()}<div class="chips">${a.genres.slice(0, 3).map(g => `<span class="chip">${esc(g)}</span>`).join('')}${saved ? `<span class="chip saved">Đang ở: ${savedText}</span>` : ''}</div><div class="feature-meta">${esc(a.format)} · ${esc(a.year)} · ${esc(a.episodes)} tập${a.score ? ' · AniList ' + (a.score / 10).toFixed(1) + '/10' : ''}</div></div></article>`;
  updateFavBtn();
  $('resultActions').classList.remove('hidden');
  $('randomNote').textContent = db.settings.autoNext ? 'Chọn trạng thái xong, app sẽ tự random bộ tiếp theo.' : 'Bấm Random khi muốn xem bộ khác.';
}
function setActionsDisabled(on) {
  ['unwatchedBtn', 'watchingBtn', 'watchedBtn', 'neverBtn'].forEach(id => $(id).disabled = on);
}
async function pick(status) {
  if (!current || locked || busy) return;
  let startEp = null;
  if (status === 'watching') { // hỏi đang ở tập mấy trước khi lưu
    const who = current, r = await askEpisode(who, { initial: db.items[who.id]?.progress ?? 1 });
    if (typeof r !== 'number' || current !== who || locked || busy) return;
    if (totalEps(who) && r >= totalEps(who)) return pick('watched'); // đã xem tới tập cuối
    startEp = r;
  }
  locked = true; setActionsDisabled(true);
  const a = current;
  const snap = { items: JSON.parse(JSON.stringify(db.items)), franchises: JSON.parse(JSON.stringify(db.franchises)) };
  setItem(a, status);
  if (startEp !== null) { db.items[a.id].progress = startEp; persist(); }
  toast(STATUS_TEXT[status]);
  if (status === 'watched') {
    let rateList = [a];
    if (db.settings.seasonPopup) {
      try { // hỏi các mùa liên quan
        $('randomNote').textContent = 'Đang kiểm tra các mùa / phần liên quan...';
        const rel = await getRelated(a.id);
        if (rel.some(r => !statusOf(r.id))) {
          const before = new Set(rel.filter(r => statusOf(r.id) === 'watched').map(r => r.id));
          await openRelated(a, rel);
          rateList = [a, ...rel.filter(r => statusOf(r.id) === 'watched' && !before.has(r.id))];
        }
        groupFrom(a, rel);
      } catch { /* lỗi mạng: bỏ qua pop-up mùa */ }
    }
    if (db.settings.ratingPopup) await openRatings(rateList, db.settings.autoNext);
  }
  locked = false; setActionsDisabled(false);
  $('randomNote').textContent = db.settings.autoNext ? 'Chọn trạng thái xong, app sẽ tự random bộ tiếp theo.' : 'Bấm Random khi muốn xem bộ khác.';
  if (db.settings.autoNext) await nextRandom(); else showCurrent(a);
  lastAction = { snap, anime: a, next: db.settings.autoNext && current && current.id !== a.id ? current : null };
  showUndo(`${STATUS_SHORT[status]}: ${T(a)}`);
}
const STATUS_SHORT = { watched: 'Đã xem', watching: 'Đang xem', unwatched: 'Định xem', never: 'Không xem' };
function showUndo(text) {
  const mine = lastAction;
  $('randomNote').innerHTML = `<span class="undo-note"><span>${esc(text)}</span><button class="undo-link" id="undoBtn">↶ Hoàn tác</button></span>`;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => {
    if (lastAction === mine && $('undoBtn')) $('randomNote').textContent = db.settings.autoNext ? 'Chọn trạng thái xong, app sẽ tự random bộ tiếp theo.' : 'Bấm Random khi muốn xem bộ khác.';
  }, 8000);
}
function undoLast() {
  const u = lastAction; if (!u || locked || busy) return;
  lastAction = null; clearTimeout(undoTimer);
  db.items = u.snap.items; db.franchises = u.snap.franchises;
  if (u.next && !queue.some(x => x.id === u.next.id)) { queue.unshift(u.next); saveQueue(); } // bộ vừa hiện không bị mất
  current = u.anime; db.lastRandom = u.anime.id;
  persist(); showCurrent(u.anime); toast('Đã hoàn tác');
}

/* ---------- các mùa / OVA / spin-off ---------- */
const NODE_FIELDS = 'id type format status isAdult title{romaji english userPreferred} coverImage{large extraLarge} seasonYear startDate{year month day} episodes';
const RELATED_QUERY = `query($ids:[Int]){Page(page:1,perPage:50){media(id_in:$ids,type:ANIME){${NODE_FIELDS} relations{edges{relationType(version:2) node{${NODE_FIELDS}}}}}}}`;

/* Đi theo các liên kết (mùa, OVA, movie, spin-off) của AniList, nhiều bộ cùng lúc */
async function crawl(seeds, maxDepth = 4, maxNodes = 400) {
  const info = new Map(), adj = new Map(), visited = new Set(seeds);
  const link = (a, b) => {
    if (!adj.has(a)) adj.set(a, new Set()); if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a).add(b); adj.get(b).add(a);
  };
  let frontier = [...seeds];
  for (let d = 0; d < maxDepth && frontier.length && info.size < maxNodes; d++) {
    const next = [];
    for (let i = 0; i < frontier.length; i += 50) {
      const data = await gql(RELATED_QUERY, { ids: frontier.slice(i, i + 50) });
      for (const m of data.Page.media) {
        if (!info.has(m.id)) info.set(m.id, { ...normalize(m), upcoming: m.status === 'NOT_YET_RELEASED' });
        for (const e of (m.relations?.edges || [])) {
          const n = e.node;
          if (!REL_FOLLOW.has(e.relationType) || !n || n.type !== 'ANIME' || n.isAdult || n.format === 'MUSIC') continue;
          link(m.id, n.id);
          if (!info.has(n.id)) info.set(n.id, { ...normalize(n), rel: e.relationType, upcoming: n.status === 'NOT_YET_RELEASED' });
          if (!visited.has(n.id)) { visited.add(n.id); next.push(n.id); }
        }
      }
    }
    frontier = next;
  }
  return { info, adj };
}
function componentOf(start, adj) {
  const comp = new Set(), stack = [start];
  while (stack.length) {
    const x = stack.pop(); if (comp.has(x)) continue;
    comp.add(x); for (const y of (adj.get(x) || [])) if (!comp.has(y)) stack.push(y);
  }
  return comp;
}
const relCache = new Map();
function getRelated(id) {
  if (!relCache.has(id)) {
    if (relCache.size > 60) relCache.delete(relCache.keys().next().value);
    relCache.set(id, fetchRelated(id).catch(e => { relCache.delete(id); throw e; }));
  }
  return relCache.get(id);
}
async function fetchRelated(rootId) {
  const { info, adj } = await crawl([rootId], 4, 31);
  const comp = componentOf(rootId, adj);
  comp.delete(rootId);
  return [...comp].map(id => info.get(id)).filter(Boolean)
    .sort((a, b) => (a.startKey ?? 99999999) - (b.startKey ?? 99999999) || a.id - b.id);
}

/* ---------- gộp các mùa thành một "bộ" ---------- */
function fkey(it) { return String(it.franchise || it.id); }
function yearKey(a) { return typeof a.year === 'number' ? a.year * 10000 + 1232 : 99999999; } // 1232 = chỉ biết năm, luôn xếp sau ngày thật của cùng năm
function isPreciseKey(k) { return typeof k === 'number' && k < 99999999 && k % 10000 !== 1232; }
function seqKey(a) { return a.startKey ?? yearKey(a); }
function bySeq(a, b) { return seqKey(a) - seqKey(b) || a.id - b.id; }
function fromDb(id) { const it = db.items[id]; return it ? { id: it.id, title: it.title, romaji: it.romaji, titleEn: it.titleEn, image: it.image, format: it.format, year: it.year, startKey: it.startKey } : null; }
function pickRoot(c) { // mùa đầu tiên (ưu tiên TV) làm gốc: bìa và tên của cả bộ
  const tv = c.filter(n => n.format === 'TV' || n.format === 'TV_SHORT');
  return (tv.length ? tv : c).reduce((b, n) => seqKey(n) < seqKey(b) || (seqKey(n) === seqKey(b) && n.id < b.id) ? n : b);
}
function applyComponent(compIds, info, ignoreOld = false) {
  const nodes = [...compIds].map(id => info.get(id) || fromDb(id)).filter(Boolean);
  const oldGroups = new Set();
  for (const id of compIds) { const f = db.items[id]?.franchise; if (f) oldGroups.add(String(f)); }
  const cand = [...nodes];
  if (!ignoreOld) for (const g of oldGroups) { // bản ghi cũ chỉ dùng khi có ngày chính xác
    const r = db.franchises[g];
    if (r && isPreciseKey(r.startKey) && !nodes.some(n => n.id === r.id)) cand.push(r);
  }
  if (!cand.length) return;
  const root = pickRoot(cand), gid = String(root.id);
  db.franchises[gid] = { id: root.id, title: root.title, romaji: root.romaji || '', titleEn: root.titleEn || '', image: root.image, format: root.format, year: root.year, startKey: root.startKey };
  for (const it of Object.values(db.items)) {
    if (compIds.has(it.id) || oldGroups.has(String(it.franchise))) it.franchise = gid;
  }
  for (const g of oldGroups) if (g !== gid) delete db.franchises[g];
}
function pruneFranchises() {
  const used = new Set(Object.values(db.items).map(it => String(it.franchise)));
  for (const g of Object.keys(db.franchises)) if (!used.has(g)) delete db.franchises[g];
}
function groupFrom(a, rel) { // dùng ngay dữ liệu pop-up vừa tải
  applyComponent(new Set([a.id, ...rel.map(r => r.id)]), new Map([[a.id, a], ...rel.map(r => [r.id, r])]));
  persist();
}
let grouping = false, groupTimer = null, groupFailAt = 0;
function needsGrouping() { return Object.values(db.items).some(it => !it.franchise || it.titleEn === undefined || it.startKey === undefined); }
function scheduleGrouping() {
  if (groupTimer || grouping || !needsGrouping() || Date.now() - groupFailAt < 60000) return;
  groupTimer = setTimeout(() => { groupTimer = null; groupPending(); }, 2000);
}
async function groupIds(ids, ignoreOld = false) {
  grouping = true;
  try {
    const { info, adj } = await crawl(ids);
    for (const id of ids) {
      const it = db.items[id], inf = info.get(id); if (!it) continue;
      if (it.titleEn === undefined) it.titleEn = inf?.titleEn || '';
      if (inf && isPreciseKey(inf.startKey)) it.startKey = inf.startKey; // bổ sung ngày chiếu chính xác
    }
    const seen = new Set(); let comps = 0;
    for (const id of ids) {
      if (seen.has(id)) continue;
      const comp = componentOf(id, adj); comp.add(id);
      comp.forEach(x => seen.add(x));
      applyComponent(comp, info, ignoreOld); comps++;
    }
    pruneFranchises(); saveDb(); renderAll();
    return comps;
  } finally { grouping = false; }
}
async function groupPending() {
  const ids = Object.values(db.items).filter(it => !it.franchise || it.titleEn === undefined || it.startKey === undefined).map(it => it.id);
  if (!ids.length || grouping) return;
  try {
    const comps = await groupIds(ids);
    if (ids.length >= 2 && comps < ids.length) toast(`Đã gộp ${ids.length} phần thành ${comps} bộ`);
  } catch { groupFailAt = Date.now(); }
}
async function regroupAll() {
  const btn = $('regroupBtn'), st = $('groupStatus');
  const ids = Object.values(db.items).map(it => it.id);
  if (!ids.length) { st.textContent = 'Chưa có bộ nào để gộp.'; return; }
  if (grouping) { st.textContent = 'Đang gộp, đợi một chút...'; return; }
  btn.disabled = true; st.textContent = 'Đang gộp... (cần mạng)';
  try {
    await groupIds(ids, true);
    const n = new Set(Object.values(db.items).map(fkey)).size;
    st.textContent = `Xong: ${ids.length} phần nằm trong ${n} bộ.`;
  } catch (e) { st.textContent = e.message || 'Không gộp được, thử lại sau.'; }
  finally { btn.disabled = false; }
}

function openRelated(origin, rel) {
  return new Promise(resolve => {
    relState = { origin, rel, resolve };
    $('relTitle').textContent = T(origin);
    $('relSub').textContent = `Có ${rel.length} phần liên quan (mùa, OVA, movie, spin-off). Chọn trạng thái cho từng phần hoặc áp dụng cho tất cả.`;
    $('relDone').textContent = db.settings.ratingPopup ? 'XONG · CHẤM ĐIỂM' : (db.settings.autoNext ? 'XONG · RANDOM TIẾP' : 'XONG');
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
  return `<div class="status-btns">${[['unwatched', 'Định xem'], ['watching', 'Đang xem'], ['watched', 'Đã xem'], ['never', 'Không xem']].map(([k, t]) => `<button class="st-btn ${k}${st === k ? ' active' : ''}" data-id="${id}" data-st="${k}">${t}</button>`).join('')}</div>`;
}
function renderRelated() {
  if (!relState) return;
  $('relList').innerHTML = relState.rel.map(r => `<div class="rel-item"><div class="result-top"><img src="${esc(r.image)}" alt="" loading="lazy"><div><strong>${esc(T(r))}</strong><small>${esc(r.format)} · ${esc(r.year)} · ${esc(r.episodes)} tập${r.upcoming ? ' · Sắp chiếu' : ''}</small><br><span class="rel-tag">${esc(REL_LABEL[r.rel] || r.rel)}</span></div></div>${statusButtons(r.id)}</div>`).join('');
}

/* ---------- Thư viện ---------- */
function groupsByStatus(status) {
  if (status !== 'watched') { // Định xem / Không xem: mỗi mùa là một thẻ riêng, đúng bìa và tên của nó
    return Object.values(db.items).filter(it => it.status === status).map(it => ({ key: 'i' + it.id, members: [it], head: it }));
  }
  const map = new Map();
  for (const it of Object.values(db.items)) {
    if (it.status !== status) continue;
    const k = fkey(it); if (!map.has(k)) map.set(k, []); map.get(k).push(it);
  }
  return [...map.entries()].map(([key, members]) => {
    members.sort(bySeq);
    return { key, members, head: db.franchises[key] || members[0] };
  });
}
function avgOf(list) { const r = list.filter(x => x.rating); return r.length ? r.reduce((s, x) => s + x.rating, 0) / r.length : null; }
function fmtAvg(v) { return Number.isInteger(v) ? String(v) : v.toFixed(1); }
const SORT_LABEL = { recent: 'Mới thêm nhất', oldest: 'Cũ nhất', az: 'Tên A→Z', yearDesc: 'Năm mới nhất', yearAsc: 'Năm cũ nhất', rating: 'Điểm cao nhất', progress: 'Gần xong nhất' };
const SORT_BY_TAB = {
  unwatched: ['recent', 'oldest', 'az', 'yearDesc', 'yearAsc'],
  watching: ['recent', 'oldest', 'progress', 'az', 'yearDesc', 'yearAsc'],
  watched: ['recent', 'oldest', 'rating', 'az', 'yearDesc', 'yearAsc'],
  never: ['recent', 'oldest', 'az', 'yearDesc', 'yearAsc']
};
function currentSort() { const m = db.settings.librarySort[filter]; return SORT_BY_TAB[filter].includes(m) ? m : 'recent'; }
function sortGroups(groups, mode) {
  const meta = new Map(groups.map(g => {
    const m = g.members, t = totalEps(m[0]);
    return [g, { at: Math.max(0, ...m.map(x => x.statusAt || 0)), year: yearOf(g.head), name: T(g.head).toLowerCase(), rating: avgOf(m), prog: t ? (m[0].progress || 0) / t : 0 }];
  }));
  const M = g => meta.get(g);
  if (mode === 'recent' || mode === 'oldest') { // bộ cũ chưa có ngày thêm luôn nằm cuối
    const dated = groups.filter(g => M(g).at > 0), undated = groups.filter(g => !M(g).at);
    dated.sort((a, b) => mode === 'recent' ? M(b).at - M(a).at : M(a).at - M(b).at);
    return [...dated, ...undated];
  }
  const nullsLast = (x, y, f) => x === null || x === undefined ? (y === null || y === undefined ? 0 : 1) : (y === null || y === undefined ? -1 : f(x, y));
  const cmp = {
    az: (a, b) => M(a).name.localeCompare(M(b).name, 'vi', { sensitivity: 'base' }),
    yearDesc: (a, b) => nullsLast(M(a).year, M(b).year, (x, y) => y - x),
    yearAsc: (a, b) => nullsLast(M(a).year, M(b).year, (x, y) => x - y),
    rating: (a, b) => nullsLast(M(a).rating, M(b).rating, (x, y) => y - x),
    progress: (a, b) => M(b).prog - M(a).prog
  }[mode];
  return [...groups].sort(cmp);
}
function renderLibraryTools(n) {
  const lg = db.settings.libraryGenres;
  $('sortBtn').textContent = '⇅ ' + SORT_LABEL[currentSort()];
  $('lgBtn').textContent = lg.length ? `Thể loại · ${lg.length}` : 'Thể loại';
  $('lgBtn').classList.toggle('on', lg.length > 0);
  $('libCount').classList.toggle('hidden', !lg.length);
  if (lg.length) $('libCount').innerHTML = `${n} bộ khớp thể loại: ${esc(lg.join(', '))} · <button class="link-clear" id="lgClear">Xóa lọc</button>`;
}
function openSort() {
  $('sortList').innerHTML = SORT_BY_TAB[filter].map(k => `<button class="sort-opt${k === currentSort() ? ' active' : ''}" data-sort="${k}"><span>${SORT_LABEL[k]}</span><i>${k === currentSort() ? '✓' : ''}</i></button>`).join('');
  $('sortModal').classList.add('open');
}
function renderLgChips() {
  $('lgChips').innerHTML = GENRES.map(g => `<button class="fchip${db.settings.libraryGenres.includes(g) ? ' on' : ''}" data-val="${esc(g)}">${esc(g)}</button>`).join('');
}
function renderLibrary() {
  const q = $('librarySearch').value.toLowerCase();
  ['unwatched', 'watching', 'watched', 'never'].forEach(s => { $(s + 'Count').textContent = groupsByStatus(s).length; });
  const lg = db.settings.libraryGenres;
  let groups = groupsByStatus(filter).filter(g => [g.head.title, g.head.romaji, g.head.titleEn, ...g.members.flatMap(m => [m.title, m.romaji, m.titleEn])].filter(Boolean).join(' ').toLowerCase().includes(q));
  if (lg.length) groups = groups.filter(g => g.members.some(m => lg.every(x => (m.genres || []).includes(x))));
  groups = sortGroups(groups, currentSort());
  renderLibraryTools(groups.length);
  const actions = a => {
    if (a.status === 'unwatched') return `<button data-action="watching" data-id="${a.id}">▶ Đang xem</button><button class="mark-watched" data-action="watched" data-id="${a.id}">✓ Đã xem</button><button class="mark-never wide" data-action="never" data-id="${a.id}">⊘ Không xem</button>`;
    if (a.status === 'watching') return `<button class="mark-more" data-action="plus" data-id="${a.id}">＋1 tập</button><button class="mark-watched" data-action="watched" data-id="${a.id}">✓ Đã xem</button>`;
    if (a.status === 'watched') return `<button data-action="unwatched" data-id="${a.id}">↶ Định xem</button><button class="rate-btn" data-action="rate" data-id="${a.id}">★ Chấm điểm</button>`;
    return `<button class="mark-watched" data-action="watched" data-id="${a.id}">✓ Đã xem</button><button data-action="unwatched" data-id="${a.id}">↶ Định xem</button>`;
  };
  const prog = a => {
    if (a.status !== 'watching') return '';
    const t = totalEps(a), p = a.progress || 0;
    return `<button class="prog" data-action="ep" data-id="${a.id}"><span class="prog-bar"><i style="width:${t ? Math.min(100, Math.round(p / t * 100)) : 0}%"></i></span><span>Tập ${p}${t ? '/' + t : ''} ✎</span></button>`;
  };
  $('libraryGrid').innerHTML = groups.map(g => {
    const h = g.head, multi = g.members.length > 1, avg = avgOf(g.members);
    const act = multi ? `<button class="mark-more" data-action="open" data-fk="${esc(g.key)}">▾ Xem ${g.members.length} phần</button>` : actions(g.members[0]);
    const fm = g.members[0], favAny = g.members.some(x => x.favorite);
    const delBtn = `<button class="del-btn" ${multi ? `data-del-fk="${esc(g.key)}"` : `data-del-id="${fm.id}"`} aria-label="Xóa khỏi thư viện">🗑</button>`;
    const favBtn = `<button class="fav-btn${favAny ? ' on' : ''}" ${multi ? `data-fav-fk="${esc(g.key)}"` : `data-fav-id="${fm.id}"`} aria-label="Yêu thích">${favAny ? '★' : '☆'}</button>`;
    return `<article class="anime-card"><div class="cover-wrap"><img src="${esc(h.image)}" alt="" loading="lazy">${delBtn}${favBtn}</div><div class="anime-card-body"><h3>${esc(T(h))}</h3><p>${esc(h.format)} · ${esc(h.year)}${multi ? ' · ' + g.members.length + ' phần' : ''}</p>${!multi && g.members[0].id !== h.id ? `<p class="card-sub">${esc(T(g.members[0]))}</p>` : ''}${!multi ? prog(g.members[0]) : ''}<div class="card-actions">${act}</div>${avg !== null ? `<p style="margin-top:8px;color:#c4a6ff">★ ${fmtAvg(avg)}/10</p>` : ''}</div></article>`;
  }).join('');
  $('libraryEmpty').innerHTML = (q || lg.length) ? 'Không có bộ nào khớp.<br><span>Thử đổi từ khóa hoặc bỏ lọc thể loại.</span>' : 'Chưa có anime nào ở đây.<br><span>Hãy random một bộ rồi lưu vào thư viện nhé.</span>';
  $('libraryEmpty').classList.toggle('hidden', groups.length !== 0);
}

/* ---------- xem các phần của một bộ ---------- */
let frKey = null;
function membersOf(fk) { return Object.values(db.items).filter(it => fkey(it) === fk).sort(bySeq); }
function openFranchise(fk) {
  frKey = fk; renderFranchise();
  if (!frKey) return;
  $('franchiseModal').classList.add('open');
  $('franchiseModal').querySelector('.sheet').scrollTop = 0;
}
function closeFranchise() { $('franchiseModal').classList.remove('open'); frKey = null; }
function renderFranchise() {
  if (!frKey) return;
  const ms = membersOf(frKey);
  if (!ms.length) { closeFranchise(); return; }
  const head = db.franchises[frKey] || ms[0];
  $('frTitle').textContent = T(head);
  $('frSub').textContent = `${ms.length} phần đã lưu trong bộ này. Chạm vào trạng thái để đổi.`;
  $('frList').innerHTML = ms.map(a => `<div class="rel-item"><div class="result-top"><img src="${esc(a.image)}" alt="" loading="lazy"><div><strong>${esc(T(a))}</strong><small>${esc(a.format)} · ${esc(a.year)} · ${esc(a.episodes)} tập</small></div><div class="row-actions"><button class="del-mini" data-del-id="${a.id}" aria-label="Xóa khỏi thư viện">🗑</button>${a.status === 'watched' ? `<button class="rate-mini" data-rate="${a.id}">${a.rating ? '★ ' + a.rating + '/10' : '☆ Chấm'}</button>` : ''}<button class="fav-remove" data-fav-id="${a.id}" aria-label="Yêu thích">${a.favorite ? '★' : '☆'}</button></div></div>${statusButtons(a.id)}</div>`).join('');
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
          <strong>${esc(T(a))}</strong>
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
    rateState = { list: list.map(a => ({ id: a.id, title: a.title, romaji: a.romaji, titleEn: a.titleEn, image: a.image, format: a.format, year: a.year })), resolve };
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
    return `<div class="rate-item"><div class="result-top"><img src="${esc(a.image)}" alt="" loading="lazy"><div><strong>${esc(T(a))}</strong><small>${esc(a.format)} · ${esc(a.year)}</small></div></div><div class="score-row">${chips}</div></div>`;
  }).join('');
}
function ratedGroups() {
  const map = new Map();
  for (const it of Object.values(db.items)) {
    if (it.status !== 'watched' || !it.rating) continue;
    const k = fkey(it); if (!map.has(k)) map.set(k, []); map.get(k).push(it);
  }
  return [...map.entries()].map(([key, members]) => ({ key, members: members.sort(bySeq), head: db.franchises[key] || members[0], avg: avgOf(members) }))
    .sort((a, b) => b.avg - a.avg);
}
function renderRatings() {
  const gs = ratedGroups();
  $('ratedTotal').textContent = gs.length;
  $('averageRating').textContent = gs.length ? (gs.reduce((s, g) => s + g.avg, 0) / gs.length).toFixed(1) : '—';
  $('ratedList').innerHTML = gs.map(g => `<div class="rated-item" data-fk="${esc(g.key)}"><img src="${esc(g.head.image)}" alt=""><div><strong>${esc(T(g.head))}</strong><small>${esc(g.head.format)} · ${esc(g.head.year)}${g.members.length > 1 ? ' · ' + g.members.length + ' phần đã chấm' : ''}</small></div><b>${fmtAvg(g.avg)}/10</b></div>`).join('');
  $('ratingsEmpty').classList.toggle('hidden', gs.length !== 0);
}
function renderStats() {
  const all = Object.values(db.items).filter(a => a.status);
  const count = s => s === 'watched' ? new Set(all.filter(a => a.status === 'watched').map(fkey)).size : all.filter(a => a.status === s).length;
  const watched = count('watched'), watching = count('watching'), unwatched = count('unwatched'), never = count('never');
  const gs = ratedGroups();
  const avg = gs.length ? (gs.reduce((s, g) => s + g.avg, 0) / gs.length).toFixed(1) : '—';
  const base = watched + watching + unwatched;
  const pct = base ? Math.min(100, Math.round(watched / base * 100)) : 0;
  $('statTotal').textContent = new Set(all.map(a => a.status === 'watched' ? fkey(a) : 'i' + a.id)).size; $('statWatched').textContent = watched;
  $('statWatching').textContent = watching; $('statUnwatched').textContent = unwatched; $('statNever').textContent = never;
  $('statAverage').textContent = avg; $('progressLabel').textContent = pct + '%'; $('progressBar').style.width = pct + '%';
}
function favoriteStatusButtons(id) {
  const st = statusOf(id);
  return `<div class="status-btns fav-two">
    <button class="st-btn unwatched${st === 'unwatched' ? ' active' : ''}" data-id="${id}" data-st="unwatched">Định xem</button>
    <button class="st-btn watched${st === 'watched' ? ' active' : ''}" data-id="${id}" data-st="watched">Đã xem</button>
  </div>`;
}
function renderFavorites() {
  const favs = Object.values(db.items).filter(x => x.favorite).sort((a, b) => (b.favAt || 0) - (a.favAt || 0));
  $('favCount').textContent = favs.length;
  $('favList').innerHTML = favs.map(a => `<div class="result-row"><div class="result-top"><img src="${esc(a.image)}" alt="" loading="lazy"><div><strong>${esc(T(a))}</strong><small>${esc(a.format)} · ${esc(a.year)}</small></div><button class="fav-remove" data-unfav="${a.id}" aria-label="Bỏ yêu thích">★</button></div>${favoriteStatusButtons(a.id)}</div>`).join('');
  $('favEmpty').classList.toggle('hidden', favs.length !== 0);
}
function renderAll() {
  renderLibrary(); renderRatings(); renderStats(); renderSearch(); renderRelated(); renderRateModal(); renderFavorites(); renderFranchise(); renderNews(); renderSeason(); renderNewsDetail(); renderSettings(); renderFilterBtn(); renderContinue(); updateFavBtn();
}

/* ---------- News: anime sắp ra mắt / mới lên sóng (từ AniList) ---------- */
const NEWS_KEY = 'soraphine-news-v4';
const NEWS_TTL = 3 * 60 * 60 * 1000; // 3 giờ
const NEWS_FIELDS = 'id isAdult siteUrl title{romaji english userPreferred} coverImage{large extraLarge} bannerImage format status seasonYear startDate{year month day} episodes duration genres averageScore popularity description(asHtml:false) studios(isMain:true){nodes{name}} nextAiringEpisode{episode airingAt} trailer{id site}';
const NEWS_FORMATS = '[TV,TV_SHORT,MOVIE,ONA,OVA]';
const NEWS_TABS = {
  mine: { note: 'Các bộ trong Đang xem, Định xem và Yêu thích của bạn đang chiếu hoặc sắp ra mắt.' },
  upcoming: { note: 'Những bộ sắp ra mắt được quan tâm nhiều nhất.', args: `status:NOT_YET_RELEASED,sort:POPULARITY_DESC` },
  new: { note: 'Những bộ vừa lên sóng trong 60 ngày qua.', args: `status:RELEASING,startDate_greater:$since,sort:POPULARITY_DESC` },
  hot: { note: 'Những bộ đang chiếu được xem nhiều nhất lúc này.', args: `status:RELEASING,sort:TRENDING_DESC` }
};
let newsTab = 'mine', newsCache = readJSON(NEWS_KEY, {}), newsItems = [], newsLoading = 0, newsOpenId = null;

function todayInt(offsetDays = 0) {
  const d = new Date(); d.setDate(d.getDate() + offsetDays);
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}
function plainText(html = '') {
  try { return (new DOMParser().parseFromString(String(html).replace(/<\/?(br|p)\s*\/?>/gi, ' '), 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim(); }
  catch { return String(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(); }
}
function normalizeNews(m) {
  const t = m.trailer;
  const trailerUrl = t?.id && t.site === 'youtube' ? 'https://www.youtube.com/watch?v=' + t.id : (t?.id && t.site === 'dailymotion' ? 'https://www.dailymotion.com/video/' + t.id : '');
  return {
    ...normalize(m),
    banner: m.bannerImage || '',
    status: undefined, // không đụng tới trạng thái xem của người dùng
    airStatus: m.status, sd: m.startDate || {},
    duration: m.duration || null, popularity: m.popularity || 0,
    desc: plainText(m.description).slice(0, 600),
    studio: m.studios?.nodes?.[0]?.name || '',
    nextEp: m.nextAiringEpisode?.episode || null, nextAt: m.nextAiringEpisode?.airingAt || null,
    trailerUrl, siteUrl: m.siteUrl || ''
  };
}
function pad2(n) { return String(n).padStart(2, '0'); }
function dateText(sd = {}) {
  if (sd.year && sd.month && sd.day) return `${pad2(sd.day)}/${pad2(sd.month)}/${sd.year}`;
  if (sd.year && sd.month) return `Tháng ${sd.month}/${sd.year}`;
  if (sd.year) return `Năm ${sd.year}`;
  return 'Chưa có ngày chiếu';
}
function newsBadge(n) {
  const sd = n.sd || {};
  if (sd.year && sd.month && sd.day) {
    const now = new Date(); now.setHours(0, 0, 0, 0);
    const days = Math.round((new Date(sd.year, sd.month - 1, sd.day) - now) / 86400000);
    if (days > 1) return { text: `Còn ${days} ngày`, cls: 'soon' };
    if (days === 1) return { text: 'Ngày mai', cls: 'soon' };
    if (days === 0) return { text: 'Hôm nay', cls: 'now' };
    return { text: `Đã chiếu ${-days} ngày`, cls: 'now' };
  }
  return { text: sd.year ? 'Sắp tới' : 'Chưa có lịch', cls: 'tba' };
}
function nextEpText(n) {
  if (!n.nextAt || !n.nextEp) return '';
  const d = new Date(n.nextAt * 1000);
  return `Tập ${n.nextEp} · ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function updateNewsNote(tab) {
  if (tab === 'mine' && !newsItems.length && newsCache.mine && newsCache.mine.key === mineIds().join(',')) {
    $('newsNote').textContent = mineIds().length ? 'Chưa có bộ nào của bạn đang chiếu hoặc sắp ra mắt.' : 'Thêm bộ vào Đang xem, Định xem hoặc Yêu thích, tin về chúng sẽ hiện ở đây.'; return;
  }
  const c = newsCache[tab], d = c ? new Date(c.t) : null;
  $('newsNote').textContent = NEWS_TABS[tab].note + (d ? ` · Cập nhật ${pad2(d.getHours())}:${pad2(d.getMinutes())}` : '');
}
async function loadNews(tab = newsTab, force = false) {
  newsTab = tab;
  document.querySelectorAll('.chip-tab').forEach(b => b.classList.toggle('active', b.dataset.news === tab));
  const cached = newsCache[tab];
  newsItems = cached?.items || [];
  const key = tab === 'mine' ? mineIds().join(',') : '', ttl = tab === 'mine' ? 60 * 60 * 1000 : NEWS_TTL;
  if (tab === 'mine' && cached && cached.key !== key) newsItems = []; // danh sách của bạn đã đổi
  renderNews(); updateNewsNote(tab);
  if (!force && cached && Date.now() - cached.t < ttl && cached.key === key) return;
  if (tab === 'mine' && !key) { newsCache[tab] = { t: Date.now(), items: [], key }; newsItems = []; renderNews(); updateNewsNote(tab); return; }
  const token = ++newsLoading, btn = $('newsRefresh');
  btn.disabled = true; btn.textContent = 'Đang làm mới...';
  if (!newsItems.length) $('newsNote').textContent = 'Đang tải tin mới...';
  try {
    let items;
    if (tab === 'mine') items = await fetchMine();
    else {
      const useSince = NEWS_TABS[tab].args.includes('$since'); // GraphQL không cho khai báo biến mà không dùng
      const q = `query${useSince ? '($since:FuzzyDateInt)' : ''}{Page(page:1,perPage:30){media(type:ANIME,isAdult:false,format_in:${NEWS_FORMATS},${NEWS_TABS[tab].args}){${NEWS_FIELDS}}}}`;
      const data = await gql(q, useSince ? { since: todayInt(-60) } : {});
      items = data.Page.media.filter(m => !m.isAdult).map(normalizeNews);
    }
    if (token !== newsLoading) return;
    newsCache[tab] = { t: Date.now(), items, key };
    try { localStorage.setItem(NEWS_KEY, JSON.stringify(newsCache)); } catch {}
    if (newsTab === tab) { newsItems = items; renderNews(); updateNewsNote(tab); }
    if (force) toast(items.length ? 'Đã cập nhật tin mới' : 'Chưa có tin nào ở mục này');
  } catch (e) {
    if (token === newsLoading && newsTab === tab) $('newsNote').textContent = (newsItems.length ? 'Không cập nhật được, đang hiện tin cũ. ' : '') + (e.message || 'Không tải được tin.');
    if (force && token === newsLoading) toast('Không làm mới được');
  } finally {
    if (token === newsLoading) { btn.disabled = false; btn.textContent = '↻ Làm mới'; }
  }
}
function mineIds() {
  return [...new Set(Object.values(db.items).filter(it => it.status === 'watching' || it.status === 'unwatched' || it.favorite).map(it => it.id))].sort((a, b) => a - b);
}
function eventTime(n) {
  if (n.nextAt) return n.nextAt * 1000;
  const d = n.sd || {};
  return d.year ? new Date(d.year, (d.month || 1) - 1, d.day || 1).getTime() : Infinity;
}
async function fetchMine() {
  const ids = mineIds(), out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const data = await gql(`query($ids:[Int]){Page(page:1,perPage:50){media(id_in:$ids,type:ANIME){${NEWS_FIELDS}}}}`, { ids: ids.slice(i, i + 50) });
    out.push(...data.Page.media.filter(m => !m.isAdult && (m.status === 'RELEASING' || m.status === 'NOT_YET_RELEASED')).map(normalizeNews));
  }
  return out.sort((a, b) => eventTime(a) - eventTime(b));
}
function countdownText(n) {
  if (!n.nextAt || !n.nextEp) return '';
  const diff = n.nextAt * 1000 - Date.now();
  if (diff <= 0) return `Tập ${n.nextEp} · sắp chiếu`;
  const h = Math.floor(diff / 3600000), d = Math.floor(h / 24);
  return `Tập ${n.nextEp} · còn ${h < 24 ? Math.max(1, h) + ' giờ' : d + ' ngày'}`;
}
function unseenAired(n) { // số tập đã chiếu mà bạn chưa xem (chỉ với bộ Đang xem)
  const it = db.items[n.id];
  return it && it.status === 'watching' && n.nextEp ? Math.max(0, (n.nextEp - 1) - (it.progress || 0)) : 0;
}
function savedLabel(id) {
  const it = db.items[id]; if (!it || !it.status) return '';
  const t = totalEps(it);
  return STATUS_SHORT[it.status] + (it.status === 'watching' ? ` · Tập ${it.progress || 0}${t ? '/' + t : ''}` : '');
}
function newsCardHtml(n, mine = false, season = false) {
  const b = newsBadge(n), saved = savedLabel(n.id), ep = mine ? countdownText(n) : nextEpText(n), unseen = unseenAired(n), fav = !!db.items[n.id]?.favorite;
  const meta = [n.format, n.episodes !== '—' ? n.episodes + ' tập' : '', n.studio].filter(Boolean).join(' · ');
  return `<article class="news-card" data-news-id="${n.id}"><img src="${esc(n.image)}" alt="" loading="lazy"><div class="news-body"><h3>${esc(T(n))}</h3><div class="news-date">${esc(dateText(n.sd))}</div><div class="news-meta">${esc(meta)}</div><div class="news-tags">${season && n.score ? `<span class="news-badge score">★ ${(n.score / 10).toFixed(1)}</span>` : ''}<span class="news-badge ${b.cls}">${esc(b.text)}</span>${ep ? `<span class="news-badge ep">${esc(ep)}</span>` : ''}${unseen ? `<span class="news-badge new">Còn ${unseen} tập chưa xem</span>` : ''}${saved ? `<span class="news-badge saved">${esc(saved)}</span>` : ''}${fav ? '<span class="news-badge fav">★</span>' : ''}</div></div></article>`;
}
function renderNews() { $('newsList').innerHTML = newsItems.map(n => newsCardHtml(n, newsTab === 'mine')).join(''); }
function openNews(id) {
  newsOpenId = id; renderNewsDetail();
  if (!newsOpenId) return;
  $('newsModal').classList.add('open'); $('newsModal').querySelector('.sheet').scrollTop = 0;
}
function closeNews() { $('newsModal').classList.remove('open'); newsOpenId = null; }
function renderNewsDetail() {
  if (!newsOpenId) return;
  const n = findNews(newsOpenId);
  if (!n) { closeNews(); return; }
  const b = newsBadge(n), ep = nextEpText(n), fav = !!db.items[n.id]?.favorite;
  const meta = [n.format, n.episodes !== '—' ? n.episodes + ' tập' : '', n.duration ? n.duration + ' phút/tập' : '', n.studio, n.score ? 'AniList ' + (n.score / 10).toFixed(1) + '/10' : ''].filter(Boolean).join(' · ');
  const links = [n.trailerUrl ? `<a class="link-btn" href="${esc(n.trailerUrl)}" target="_blank" rel="noopener noreferrer">▶ Trailer</a>` : '', n.siteUrl ? `<a class="link-btn" href="${esc(n.siteUrl)}" target="_blank" rel="noopener noreferrer">AniList ↗</a>` : ''].join('');
  $('newsDetail').innerHTML = `${n.banner ? `<img class="news-banner" src="${esc(n.banner)}" alt="">` : ''}<div class="news-head"><img src="${esc(n.image)}" alt=""><div><h2>${esc(T(n))}</h2><div class="news-date">${esc(dateText(n.sd))}</div><div class="news-tags"><span class="news-badge ${b.cls}">${esc(b.text)}</span>${ep ? `<span class="news-badge ep">${esc(ep)}</span>` : ''}</div></div></div><div class="news-meta" style="margin:10px 0 8px">${esc(meta)}</div><div class="chips" style="margin-bottom:10px">${n.genres.slice(0, 4).map(g => `<span class="chip">${esc(g)}</span>`).join('')}</div><p class="news-desc">${esc(n.desc || 'Chưa có mô tả.')}</p><div class="news-actions">${statusButtons(n.id)}<div class="news-links"><button class="fav-chip${fav ? ' on' : ''}" data-news-fav="${n.id}">${fav ? '★ Yêu thích' : '☆ Yêu thích'}</button>${links}</div></div>`;
}

/* ---------- Anime theo mùa (kiểu MyAnimeList) ---------- */
const SEASONS = { winter: { label: 'Đông', m: [1, 3] }, spring: { label: 'Xuân', m: [4, 6] }, summer: { label: 'Hè', m: [7, 9] }, fall: { label: 'Thu', m: [10, 12] } };
const SEASON_ORDER = ['winter', 'spring', 'summer', 'fall'];
const SEASON_FORMATS = { all: 'TV,TV_SHORT,MOVIE,ONA,OVA', TV: 'TV,TV_SHORT', MOVIE: 'MOVIE', ONA: 'ONA', OVA: 'OVA' };
const SEASON_SORT = { popular: 'POPULARITY_DESC', score: 'SCORE_DESC', date: 'START_DATE' };
const SEASON_KEY = 'soraphine-season-v9';
let seasonItems = [], seasonPage = 1, seasonMore = false, seasonTok = 0, seasonBusy = false, seasonError = '', seasonDraft = null;
let seasonCache = readJSON(SEASON_KEY, {});
function nowSeason() { const d = new Date(), m = d.getMonth() + 1; return { season: m <= 3 ? 'winter' : m <= 6 ? 'spring' : m <= 9 ? 'summer' : 'fall', year: d.getFullYear() }; }
function seasonRange(sel) { // mùa theo tháng khởi chiếu như MAL: Đông T1–T3, Xuân T4–T6, Hè T7–T9, Thu T10–T12
  const [m1, m2] = SEASONS[sel.season].m, fi = d => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  return { m1, m2, greater: fi(new Date(sel.year, m1 - 1, 0)), lesser: fi(new Date(sel.year, m2, 1)) };
}
function seasonKey(sel) { return `${sel.season}-${sel.year}-${sel.format}-${sel.sort}`; }
async function fetchSeasonPage(sel, page) {
  const r = seasonRange(sel);
  const q = `query($page:Int){Page(page:$page,perPage:30){pageInfo{hasNextPage}media(type:ANIME,isAdult:false,format_in:[${SEASON_FORMATS[sel.format]}],startDate_greater:${r.greater},startDate_lesser:${r.lesser},sort:${SEASON_SORT[sel.sort]}){${NEWS_FIELDS}}}}`;
  const data = await gql(q, { page });
  const items = data.Page.media.filter(m => !m.isAdult).map(normalizeNews)
    .filter(n => n.sd && n.sd.year === sel.year && n.sd.month >= r.m1 && n.sd.month <= r.m2); // bỏ các bộ chỉ có năm, chưa có tháng
  return { items, hasNext: !!data.Page.pageInfo?.hasNextPage };
}
function saveSeasonCache() {
  const keys = Object.keys(seasonCache).sort((a, b) => seasonCache[b].t - seasonCache[a].t);
  keys.slice(10).forEach(k => delete seasonCache[k]); // chỉ giữ 10 mùa gần nhất
  try { localStorage.setItem(SEASON_KEY, JSON.stringify(seasonCache)); } catch {}
}
function renderSeasonHeader() {
  const sel = db.settings.seasonSel, [m1, m2] = SEASONS[sel.season].m;
  $('seasonLabel').textContent = `${SEASONS[sel.season].label} ${sel.year}`; $('seasonRange').textContent = `Th${m1} – Th${m2}`;
  document.querySelectorAll('#seasonFormats .chip-tab').forEach(b => b.classList.toggle('active', b.dataset.sf === sel.format));
  $('seasonSort').value = sel.sort;
}
function renderSeason() {
  $('seasonList').innerHTML = seasonItems.map(n => newsCardHtml(n, false, true)).join('');
  $('seasonMore').classList.toggle('hidden', !seasonMore);
  $('seasonMore').disabled = seasonBusy; $('seasonMore').textContent = seasonBusy ? 'Đang tải...' : 'Tải thêm';
  $('seasonNote').textContent = seasonError || (seasonBusy && !seasonItems.length ? 'Đang tải...' : seasonItems.length ? `${seasonItems.length}${seasonMore ? '+' : ''} bộ` : (seasonBusy ? 'Đang tải...' : 'Chưa có bộ nào trong mùa này.'));
}
async function loadSeason(more = false, force = false) {
  const sel = db.settings.seasonSel, key = seasonKey(sel);
  renderSeasonHeader(); seasonError = '';
  if (!more) {
    const c = seasonCache[key];
    seasonPage = 1;
    if (c && !force) {
      seasonItems = c.items; seasonMore = c.hasNext; renderSeason();
      const past = new Date(sel.year, SEASONS[sel.season].m[1], 1).getTime() < Date.now() - 30 * 86400000;
      if (Date.now() - c.t < (past ? 24 : 3) * 3600000) return;
    } else { seasonItems = []; seasonMore = false; }
  }
  const tok = ++seasonTok, page = more ? seasonPage + 1 : 1;
  seasonBusy = true; renderSeason();
  try {
    const r = await fetchSeasonPage(sel, page);
    if (tok !== seasonTok) return;
    if (more) { const have = new Set(seasonItems.map(x => x.id)); seasonItems = [...seasonItems, ...r.items.filter(x => !have.has(x.id))]; seasonPage = page; }
    else { seasonItems = r.items; seasonPage = 1; seasonCache[key] = { t: Date.now(), items: r.items, hasNext: r.hasNext }; saveSeasonCache(); }
    seasonMore = r.hasNext;
  } catch (e) { if (tok === seasonTok) seasonError = (seasonItems.length ? 'Không tải được thêm. ' : '') + (e.message || 'Không tải được danh sách mùa.'); }
  finally { if (tok === seasonTok) { seasonBusy = false; renderSeason(); } }
}
function setSeasonSel(patch) { db.settings.seasonSel = { ...db.settings.seasonSel, ...patch }; saveDb(); loadSeason(); }
function stepSeason(dir) {
  const sel = db.settings.seasonSel; let i = SEASON_ORDER.indexOf(sel.season) + dir, y = sel.year;
  if (i > 3) { i = 0; y++; } else if (i < 0) { i = 3; y--; }
  setSeasonSel({ season: SEASON_ORDER[i], year: y });
}
function renderSeasonPicker() {
  $('seasonGrid').innerHTML = SEASON_ORDER.map(k => `<button class="season-opt${seasonDraft.season === k ? ' active' : ''}" data-ss="${k}">${SEASONS[k].label}<small>Th${SEASONS[k].m[0]} – Th${SEASONS[k].m[1]}</small></button>`).join('');
  $('seasonYear').value = String(seasonDraft.year);
}
(() => { // danh sách năm cho ô chọn mùa
  const top = new Date().getFullYear() + 2, o = [];
  for (let y = top; y >= 1960; y--) o.push(`<option value="${y}">${y}</option>`);
  $('seasonYear').innerHTML = o.join('');
})();
function findNews(id) { return newsItems.find(x => x.id === id) || seasonItems.find(x => x.id === id); }
$('seasonPrev').addEventListener('click', () => stepSeason(-1));
$('seasonNext').addEventListener('click', () => stepSeason(1));
$('seasonPick').addEventListener('click', () => { const s = db.settings.seasonSel; seasonDraft = { season: s.season, year: s.year }; renderSeasonPicker(); $('seasonModal').classList.add('open'); });
$('seasonGrid').addEventListener('click', e => { const b = e.target.closest('.season-opt'); if (b && seasonDraft) { seasonDraft.season = b.dataset.ss; renderSeasonPicker(); } });
$('seasonYear').addEventListener('change', e => { if (seasonDraft) seasonDraft.year = Number(e.target.value); });
$('seasonNow').addEventListener('click', () => { seasonDraft = nowSeason(); renderSeasonPicker(); });
$('seasonApply').addEventListener('click', () => { if (!seasonDraft) return; const d = seasonDraft; $('seasonModal').classList.remove('open'); seasonDraft = null; setSeasonSel({ season: d.season, year: d.year }); });
$('seasonModal').addEventListener('click', e => { if (e.target === $('seasonModal')) { $('seasonModal').classList.remove('open'); seasonDraft = null; } });
$('seasonFormats').addEventListener('click', e => { const b = e.target.closest('button[data-sf]'); if (b) setSeasonSel({ format: b.dataset.sf }); });
$('seasonSort').addEventListener('change', e => setSeasonSel({ sort: e.target.value }));
$('seasonRefresh').addEventListener('click', () => loadSeason(false, true));
$('seasonMore').addEventListener('click', () => { if (!seasonBusy) loadSeason(true); });
$('seasonList').addEventListener('click', e => { const c = e.target.closest('.news-card'); if (c) openNews(Number(c.dataset.newsId)); });

/* ---------- điều hướng & sự kiện ---------- */
function switchView(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
  document.querySelectorAll('.nav-item, .drawer-item').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  if (name === 'library') renderLibrary();
  if (name === 'news') loadNews(newsTab);
  if (name === 'season') loadSeason();
  window.scrollTo(0, 0);
}
function openDrawer() { $('drawer').classList.add('open'); $('drawerBackdrop').classList.add('open'); }
function closeDrawer() { $('drawer').classList.remove('open'); $('drawerBackdrop').classList.remove('open'); }
document.querySelectorAll('.nav-item, .drawer-item').forEach(b => b.addEventListener('click', () => { switchView(b.dataset.view); closeDrawer(); }));
$('menuBtn').addEventListener('click', openDrawer);
$('drawerBackdrop').addEventListener('click', closeDrawer);
$('randomStage').addEventListener('click', e => { if (e.target.closest('#favBtn') && current) toggleFavorite(current); });
$('favList').addEventListener('click', e => {
  const u = e.target.closest('button[data-unfav]');
  if (u) { unfavorite(u.dataset.unfav); return; }
  const b = e.target.closest('button[data-st]'); if (!b) return;
  const it = db.items[b.dataset.id]; if (it) toggleStatus(it, b.dataset.st);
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
$('watchingBtn').addEventListener('click', () => pick('watching'));
$('neverBtn').addEventListener('click', () => pick('never'));
$('librarySearch').addEventListener('input', renderLibrary);
$('libraryGrid').addEventListener('click', e => {
  const del = e.target.closest('button[data-del-id], button[data-del-fk]');
  if (del) {
    if (del.dataset.delFk) { const g = groupsByStatus(filter).find(x => x.key === del.dataset.delFk); if (g) confirmDelete(g.members.map(m => m.id), T(g.head)); }
    else { const it = db.items[del.dataset.delId]; if (it) confirmDelete([it.id], T(it)); }
    return;
  }
  const fav = e.target.closest('button[data-fav-id], button[data-fav-fk]');
  if (fav) {
    if (fav.dataset.favFk) openFranchise(fav.dataset.favFk);               // thẻ nhiều phần: mở danh sách để chọn ★ từng phần
    else { const a = db.items[fav.dataset.favId]; if (a) toggleFavorite(a); }
    return;
  }
  const b = e.target.closest('button[data-action]'); if (!b) return;
  if (b.dataset.action === 'open') openFranchise(b.dataset.fk);
  else if (b.dataset.action === 'plus') plusEpisode(b.dataset.id);
  else if (b.dataset.action === 'ep') editEpisode(b.dataset.id);
  else if (b.dataset.action === 'watching') { const it = db.items[b.dataset.id]; if (it) toggleStatus(it, 'watching'); }
  else if (b.dataset.action === 'rate') openRatings([db.items[b.dataset.id]]);
  else setStatus(b.dataset.id, b.dataset.action);
});
$('searchInput').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 400); });
$('searchList').addEventListener('click', e => {
  const fav = e.target.closest('button[data-fav-id]');
  if (fav) { const a = searchResults.find(x => String(x.id) === fav.dataset.favId); if (a) toggleFavorite(a); return; }
  const b = e.target.closest('button[data-st]'); if (!b) return;
  const a = searchResults.find(x => String(x.id) === b.dataset.id); if (a) toggleStatus(a, b.dataset.st);
});
$('relList').addEventListener('click', e => {
  const b = e.target.closest('button[data-st]'); if (!b || !relState) return;
  const a = relState.rel.find(x => String(x.id) === b.dataset.id); if (a) toggleStatus(a, b.dataset.st, { rate: false });
});
document.querySelectorAll('[data-bulk]').forEach(b => b.addEventListener('click', () => {
  if (!relState) return;
  relState.rel.forEach(a => { const old = db.items[a.id] || {}; db.items[a.id] = { ...slim(a), ...old, status: b.dataset.bulk, rating: b.dataset.bulk === 'watched' ? (old.rating || null) : null }; });
  persist();
}));
$('relDone').addEventListener('click', closeRelated);
$('relatedModal').addEventListener('click', e => { if (e.target === $('relatedModal')) closeRelated(); });
$('ratedList').addEventListener('click', e => {
  const r = e.target.closest('.rated-item'); if (!r) return;
  const g = ratedGroups().find(x => x.key === r.dataset.fk); if (g) openRatings(g.members);
});
$('frList').addEventListener('click', e => {
  const dl = e.target.closest('button[data-del-id]');
  if (dl) { const it = db.items[dl.dataset.delId]; if (it) confirmDelete([it.id], T(it)); return; }
  const fv = e.target.closest('button[data-fav-id]');
  if (fv) { const f = db.items[fv.dataset.favId]; if (f) toggleFavorite(f); return; }
  const rt = e.target.closest('button[data-rate]');
  if (rt) { if (db.items[rt.dataset.rate]) openRatings([db.items[rt.dataset.rate]]); return; }
  const b = e.target.closest('button[data-st]'); if (!b) return;
  const it = db.items[b.dataset.id]; if (it) toggleStatus(it, b.dataset.st);
});
$('frDone').addEventListener('click', closeFranchise);
$('franchiseModal').addEventListener('click', e => { if (e.target === $('franchiseModal')) closeFranchise(); });
$('regroupBtn').addEventListener('click', regroupAll);
$('newsTabs').addEventListener('click', e => { const b = e.target.closest('button[data-news]'); if (b) loadNews(b.dataset.news); });
$('newsRefresh').addEventListener('click', () => loadNews(newsTab, true));
$('newsList').addEventListener('click', e => { const c = e.target.closest('.news-card'); if (c) openNews(Number(c.dataset.newsId)); });
$('newsDetail').addEventListener('click', e => {
  const f = e.target.closest('button[data-news-fav]');
  if (f) { const n = findNews(Number(f.dataset.newsFav)); if (n) toggleFavorite(n); return; }
  const b = e.target.closest('button[data-st]'); if (!b) return;
  const n = findNews(Number(b.dataset.id)); if (n) toggleStatus(n, b.dataset.st);
});
$('newsClose').addEventListener('click', closeNews);
$('newsModal').addEventListener('click', e => { if (e.target === $('newsModal')) closeNews(); });
$('rateList').addEventListener('click', e => {
  const b = e.target.closest('button[data-score]'); if (!b) return;
  const it = db.items[b.dataset.id]; if (!it || it.status !== 'watched') return;
  const n = Number(b.dataset.score);
  it.rating = it.rating === n ? null : n; // chạm lại đúng điểm đó để bỏ điểm
  persist();
});
$('rateDone').addEventListener('click', closeRatings);
$('rateModal').addEventListener('click', e => { if (e.target === $('rateModal')) closeRatings(); });

/* ---------- Tiếp tục xem ---------- */
function watchingList() {
  return Object.values(db.items).filter(it => it.status === 'watching').sort((a, b) => (b.progressAt || b.statusAt || 0) - (a.progressAt || a.statusAt || 0));
}
function renderContinue() {
  const list = watchingList();
  $('contBtn').textContent = '▶ ' + list.length; $('contBtn').classList.toggle('hidden', list.length === 0);
  if (!$('continueModal').classList.contains('open')) return;
  if (!list.length) { $('continueModal').classList.remove('open'); return; }
  $('contList').innerHTML = list.map(a => {
    const t = totalEps(a), p = a.progress || 0;
    return `<div class="rel-item"><div class="result-top"><img src="${esc(a.image)}" alt="" loading="lazy"><div><strong>${esc(T(a))}</strong><small>Tập ${p}${t ? '/' + t : ''}</small><span class="prog-bar"><i style="width:${t ? Math.min(100, Math.round(p / t * 100)) : 0}%"></i></span></div></div><div class="status-btns fav-two"><button class="st-btn plus" data-plus="${a.id}">＋1 tập</button><button class="st-btn" data-editep="${a.id}">✎ Sửa tập</button></div></div>`;
  }).join('');
}
$('contBtn').addEventListener('click', () => { $('continueModal').classList.add('open'); renderContinue(); $('continueModal').querySelector('.sheet').scrollTop = 0; });
$('contList').addEventListener('click', e => {
  const p = e.target.closest('button[data-plus]'); if (p) { plusEpisode(p.dataset.plus); return; }
  const ed = e.target.closest('button[data-editep]'); if (ed) editEpisode(ed.dataset.editep);
});
$('contDone').addEventListener('click', () => $('continueModal').classList.remove('open'));
$('continueModal').addEventListener('click', e => { if (e.target === $('continueModal')) $('continueModal').classList.remove('open'); });

/* ---------- Bộ lọc random ---------- */
function renderFilterBtn() {
  const f = db.settings.filter, n = f.formats.length + f.genres.length + ((f.yearFrom || f.yearTo) ? 1 : 0);
  $('filterBtn').textContent = n ? `Lọc · ${n}` : 'Lọc'; $('filterBtn').classList.toggle('on', n > 0);
}
function renderFilter() {
  if (!fDraft) return;
  $('fFormats').innerHTML = Object.keys(FORMAT_MAP).map(k => `<button class="fchip${fDraft.formats.includes(k) ? ' on' : ''}" data-kind="formats" data-val="${k}">${FORMAT_LABEL[k]}</button>`).join('');
  $('fGenres').innerHTML = GENRES.map(g => `<button class="fchip${fDraft.genres.includes(g) ? ' on' : ''}" data-kind="genres" data-val="${esc(g)}">${esc(g)}</button>`).join('');
  $('fYearFrom').value = String(fDraft.yearFrom || 0); $('fYearTo').value = String(fDraft.yearTo || 0);
}
function openFilter() {
  const f = db.settings.filter;
  fDraft = { formats: [...f.formats], genres: [...f.genres], yearFrom: f.yearFrom, yearTo: f.yearTo };
  renderFilter(); $('filterModal').classList.add('open'); $('filterModal').querySelector('.sheet').scrollTop = 0;
}
function closeFilter() { $('filterModal').classList.remove('open'); fDraft = null; }
function applyFilter() {
  let { yearFrom, yearTo } = fDraft;
  if (yearFrom && yearTo && yearFrom > yearTo) [yearFrom, yearTo] = [yearTo, yearFrom];
  db.settings.filter = { formats: fDraft.formats, genres: fDraft.genres, yearFrom, yearTo };
  saveDb(); filterVer++; filling = null; queue = []; saveQueue(); poolPages = { key: '', lastPage: 100 };
  renderFilterBtn(); closeFilter(); switchView('random'); nextRandom();
}
(() => { // danh sách năm cho 2 ô chọn
  const y = new Date().getFullYear() + 1, o = ['<option value="0">Bất kỳ</option>'];
  for (let i = y; i >= 1960; i--) o.push(`<option value="${i}">${i}</option>`);
  $('fYearFrom').innerHTML = o.join(''); $('fYearTo').innerHTML = o.join('');
})();
$('filterBtn').addEventListener('click', openFilter);
$('fFormats').addEventListener('click', e => toggleChip(e));
$('fGenres').addEventListener('click', e => toggleChip(e));
function toggleChip(e) {
  const b = e.target.closest('.fchip'); if (!b || !fDraft) return;
  const list = fDraft[b.dataset.kind], i = list.indexOf(b.dataset.val);
  if (i >= 0) list.splice(i, 1); else list.push(b.dataset.val);
  renderFilter();
}
$('fYearFrom').addEventListener('change', e => { if (fDraft) fDraft.yearFrom = Number(e.target.value); });
$('fYearTo').addEventListener('change', e => { if (fDraft) fDraft.yearTo = Number(e.target.value); });
$('fReset').addEventListener('click', () => { if (fDraft) { fDraft = { formats: [], genres: [], yearFrom: 0, yearTo: 0 }; renderFilter(); } });
$('fApply').addEventListener('click', () => { if (fDraft) applyFilter(); });
$('filterModal').addEventListener('click', e => { if (e.target === $('filterModal')) closeFilter(); });
$('randomNote').addEventListener('click', e => { if (e.target.closest('#undoBtn')) undoLast(); });

/* ---------- Sắp xếp / lọc thể loại của Thư viện ---------- */
$('sortBtn').addEventListener('click', openSort);
$('sortList').addEventListener('click', e => {
  const b = e.target.closest('button[data-sort]'); if (!b) return;
  db.settings.librarySort[filter] = b.dataset.sort; saveDb();
  $('sortModal').classList.remove('open'); renderLibrary();
});
$('sortModal').addEventListener('click', e => { if (e.target === $('sortModal')) $('sortModal').classList.remove('open'); });
$('lgBtn').addEventListener('click', () => { renderLgChips(); $('genreModal').classList.add('open'); });
$('lgChips').addEventListener('click', e => {
  const b = e.target.closest('.fchip'); if (!b) return;
  const l = db.settings.libraryGenres, i = l.indexOf(b.dataset.val);
  if (i >= 0) l.splice(i, 1); else l.push(b.dataset.val);
  saveDb(); renderLgChips(); renderLibrary();
});
function clearLibGenres() { db.settings.libraryGenres = []; saveDb(); renderLgChips(); renderLibrary(); }
$('lgReset').addEventListener('click', clearLibGenres);
$('libCount').addEventListener('click', e => { if (e.target.closest('#lgClear')) clearLibGenres(); });
$('lgDone').addEventListener('click', () => $('genreModal').classList.remove('open'));
$('genreModal').addEventListener('click', e => { if (e.target === $('genreModal')) $('genreModal').classList.remove('open'); });

/* ---------- Tiến độ tập ---------- */
$('epMinus').addEventListener('click', () => { if (epState) $('epInput').value = String(Math.max(0, epValue() - 1)); });
$('epPlus').addEventListener('click', () => { if (epState) $('epInput').value = String(epState.total ? Math.min(epState.total, epValue() + 1) : epValue() + 1); });
$('epInput').addEventListener('change', () => { if (epState) $('epInput').value = String(epValue()); });
$('epSave').addEventListener('click', () => { if (epState) closeEp(epValue()); });
$('epCancel').addEventListener('click', () => closeEp(null));
$('epModal').addEventListener('click', e => { if (e.target === $('epModal')) closeEp(null); });
document.querySelectorAll('[data-sw]').forEach(b => b.addEventListener('click', () => closeEp({ switch: b.dataset.sw })));

/* ---------- Cài đặt ---------- */
const EMPTY_STAGE = $('randomStage').innerHTML;
function renderSettings() {
  document.querySelectorAll('.switch[data-setting]').forEach(b => b.setAttribute('aria-checked', String(!!db.settings[b.dataset.setting])));
  document.querySelectorAll('.lang-btn').forEach(b => b.classList.toggle('active', b.dataset.lang === db.settings.titleLang));
}
let confirmCb = null;
function askConfirm({ title, text, ok = 'Đồng ý', danger = false, onOk }) {
  $('confirmTitle').textContent = title; $('confirmText').textContent = text;
  $('confirmOk').textContent = ok; $('confirmOk').classList.toggle('go', danger);
  confirmCb = onOk; $('confirmModal').classList.add('open');
}
function closeConfirm() { $('confirmModal').classList.remove('open'); confirmCb = null; }
function exportData() {
  const d = new Date(), stamp = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `soraphine-backup-${stamp}.json`; a.click();
  URL.revokeObjectURL(a.href); toast('Đã xuất bản sao lưu');
}
function importData(data) {
  let n = 0;
  for (const it of Object.values(data.items)) {
    if (!it || typeof it !== 'object' || !Number.isFinite(Number(it.id)) || typeof it.title !== 'string') continue;
    it.id = Number(it.id); db.items[it.id] = it; n++;
  }
  if (data.franchises && typeof data.franchises === 'object') Object.assign(db.franchises, data.franchises);
  if (data.settings && typeof data.settings === 'object') db.settings = normalizeSettings(data.settings);
  persist(); renderSettings();
  toast(n ? `Đã nhập ${n} mục` : 'File không có mục nào dùng được');
}
function wipeData() {
  db.items = {}; db.franchises = {}; db.lastRandom = null;
  current = null; relCache.clear();
  $('randomStage').innerHTML = EMPTY_STAGE; $('resultActions').classList.add('hidden');
  persist(); toast('Đã xóa toàn bộ dữ liệu');
}
document.querySelectorAll('.switch[data-setting]').forEach(b => b.addEventListener('click', () => {
  const k = b.dataset.setting; db.settings[k] = !db.settings[k];
  saveDb(); renderSettings();
  if (k === 'autoNext' && current) $('randomNote').textContent = db.settings.autoNext ? 'Chọn trạng thái xong, app sẽ tự random bộ tiếp theo.' : 'Bấm Random khi muốn xem bộ khác.';
}));
document.querySelectorAll('.lang-btn').forEach(b => b.addEventListener('click', () => {
  db.settings.titleLang = b.dataset.lang; saveDb(); renderSettings();
  renderAll(); if (current) showCurrent(current);
}));
$('exportBtn').addEventListener('click', exportData);
$('importBtn').addEventListener('click', () => $('importFile').click());
$('importFile').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  let data;
  try { data = JSON.parse(await f.text()); if (!data || typeof data.items !== 'object' || Array.isArray(data.items)) throw 0; }
  catch { toast('File sao lưu không hợp lệ'); return; }
  askConfirm({ title: 'Nhập bản sao lưu', text: `File có ${Object.keys(data.items).length} mục. Dữ liệu trong file sẽ được gộp vào danh sách hiện tại, mục trùng thì lấy theo file.`, ok: 'Nhập', onOk: () => importData(data) });
});
$('wipeBtn').addEventListener('click', () => askConfirm({ title: 'Xóa toàn bộ dữ liệu?', text: 'Danh sách, điểm, yêu thích đều bị xóa và không thể hoàn tác. Nên xuất bản sao lưu trước.', ok: 'Xóa hết', danger: true, onOk: wipeData }));
$('confirmCancel').addEventListener('click', closeConfirm);
$('confirmOk').addEventListener('click', () => { const cb = confirmCb; closeConfirm(); if (cb) cb(); });
$('confirmModal').addEventListener('click', e => { if (e.target === $('confirmModal')) closeConfirm(); });

/* ---------- khởi động ---------- */
renderAll();
async function migrateGroups() { // chạy một lần: tính lại bìa và tên gốc của mọi bộ đã gộp bằng ngày chiếu chính xác
  if (!Object.keys(db.items).length) { db.groupV = 2; saveDb(); return; }
  if (grouping) return;
  try { await groupIds(Object.values(db.items).map(it => it.id), true); db.groupV = 2; saveDb(); }
  catch { groupFailAt = Date.now(); }
}
if (db.groupV !== 2) migrateGroups(); else scheduleGrouping();
cleanQueue(); saveQueue();
if (queue.length < 30) refill().catch(() => {}); else preloadImages();
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('./sw.js').catch(() => {});
