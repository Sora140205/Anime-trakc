const API='https://graphql.anilist.co';
const $=id=>document.getElementById(id);
const STORE='soraphine-anime-tracker-v1';
let db=JSON.parse(localStorage.getItem(STORE)||'{"items":{},"lastRandom":null}');
let current=null,filter='unwatched';
function persist(){localStorage.setItem(STORE,JSON.stringify(db));renderAll()}
function toast(msg){const t=$('toast');t.textContent=msg;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),2300)}
function esc(s=''){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function titleOf(a){return a.title?.userPreferred||a.title?.english||a.title?.romaji||'Unknown anime'}
async function gql(query,variables={}){const r=await fetch(API,{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({query,variables})});let j={};try{j=await r.json()}catch{}if(j.errors?.length)throw new Error('AniList: '+j.errors[0].message);if(!r.ok)throw new Error('AniList API gặp lỗi HTTP '+r.status+'. Thử lại sau nhé.');if(!j.data)throw new Error('AniList không trả về dữ liệu hợp lệ. Thử lại sau nhé.');return j.data}
function normalize(a){return {id:a.id,title:titleOf(a),romaji:a.title?.romaji||'',image:a.coverImage?.large||a.coverImage?.extraLarge||'',format:a.format||'UNKNOWN',year:a.seasonYear||a.startDate?.year||'—',episodes:a.episodes??'—',genres:a.genres||[],score:a.averageScore||null,description:(a.description||'').replace(/<[^>]*>/g,' ').replace(/&amp;/g,'&').replace(/&#039;/g,"'").slice(0,260)}}
async function randomAnime(){
 $('randomBtn').disabled=true;$('randomBtn').textContent='ĐANG TÌM ANIME...';
 try{
   // Pick a random page from AniList's popularity-ranked anime catalogue.
   // AniList requires Page to include a paginated data field as well as pageInfo.
   // Its total count can be inaccurate, so stay within the documented 5,000-entry page window.
   const info=await gql(`query { Page(page:1,perPage:1){pageInfo{hasNextPage} media(type:ANIME){id}} }`);
   const maxPage=100;
   let chosen=null;
   for(let attempt=0;attempt<5;attempt++){
     const page=Math.floor(Math.random()*maxPage)+1;
     const data=await gql(`query($page:Int){Page(page:$page,perPage:50){media(type:ANIME,sort:POPULARITY_DESC,isAdult:false){id title{romaji english userPreferred} coverImage{large extraLarge} format seasonYear startDate{year} episodes genres averageScore description}}}`,{page});
     const pool=data.Page.media.map(normalize).filter(a=>!db.items[a.id]?.status || db.items[a.id].status!=='watched');
     const fresh=pool.filter(a=>String(a.id)!==String(db.lastRandom));
     const candidates=fresh.length?fresh:pool;
     if(candidates.length){chosen=candidates[Math.floor(Math.random()*candidates.length)];break}
   }
   if(!chosen)throw new Error('Không tìm được anime mới trong lượt này. Thử lại nhé.');
   current=chosen;db.lastRandom=chosen.id;localStorage.setItem(STORE,JSON.stringify(db));showCurrent(chosen);
 }catch(e){toast(e.message||'Không thể kết nối AniList.')}
 finally{$('randomBtn').disabled=false;$('randomBtn').innerHTML='<span>✦</span> RANDOM ANIME'}
}
function showCurrent(a){
 $('randomStage').innerHTML=`<article class="anime-feature"><img src="${esc(a.image)}" alt="Poster ${esc(a.title)}"><div><h2>${esc(a.title)}</h2><div class="native-title">${esc(a.romaji)}</div><div class="chips">${a.genres.slice(0,3).map(g=>`<span class="chip">${esc(g)}</span>`).join('')}</div><div class="feature-meta">${esc(a.format)} · ${esc(a.year)}<br>${esc(a.episodes)} tập${a.score?' · AniList '+(a.score/10).toFixed(1)+'/10':''}</div></div></article>`;
 const existing=db.items[a.id];
 $('resultActions').classList.remove('hidden');
 $('unwatchedBtn').textContent=existing?.status==='unwatched'?'✓ Đã lưu · Chưa xem':'＋ Chưa xem';
 $('watchedBtn').textContent=existing?.status==='watched'?'✓ Đã xem':'✓ Đã xem';
 $('ratingPanel').classList.toggle('hidden',existing?.status!=='watched');
 if(existing?.rating){$('ratingInput').value=existing.rating;$('ratingValue').textContent=existing.rating+'/10'}
 $('randomNote').textContent='Anime đã xem sẽ không xuất hiện trong những lượt random tiếp theo.';
}
function saveStatus(status){
 if(!current)return;
 const old=db.items[current.id]||{};
 db.items[current.id]={...current,...old,status,rating:status==='watched'?(old.rating||null):null};
 persist();showCurrent(current);toast(status==='watched'?'Đã thêm vào danh sách đã xem':'Đã lưu vào danh sách chưa xem');
}
function setStatus(id,status){if(!db.items[id])return;db.items[id].status=status;if(status!=='watched')db.items[id].rating=null;persist();toast(status==='watched'?'Đã chuyển sang Đã xem':'Đã chuyển sang Chưa xem')}
function saveRating(){if(!current||!db.items[current.id])return;db.items[current.id].rating=Number($('ratingInput').value);persist();toast('Đã lưu điểm đánh giá')}
function renderLibrary(){
 const items=Object.values(db.items).filter(x=>x.status===filter).filter(x=>x.title.toLowerCase().includes($('librarySearch').value.toLowerCase()));
 $('unwatchedCount').textContent=Object.values(db.items).filter(x=>x.status==='unwatched').length;
 $('watchedCount').textContent=Object.values(db.items).filter(x=>x.status==='watched').length;
 $('libraryGrid').innerHTML=items.map(a=>`<article class="anime-card"><img src="${esc(a.image)}" alt=""><div class="anime-card-body"><h3>${esc(a.title)}</h3><p>${esc(a.format)} · ${esc(a.year)}</p><div class="card-actions">${a.status==='unwatched'?`<button class="mark-watched" data-action="watched" data-id="${a.id}">✓ Đã xem</button>`:`<button data-action="unwatched" data-id="${a.id}">↶ Chưa xem</button>`}</div>${a.rating?`<p style="margin-top:8px;color:#c4a6ff">★ ${a.rating}/10</p>`:''}</div></article>`).join('');
 $('libraryEmpty').classList.toggle('hidden',items.length!==0);
}
function renderRatings(){
 const rated=Object.values(db.items).filter(x=>x.status==='watched'&&x.rating).sort((a,b)=>b.rating-a.rating);
 $('ratedTotal').textContent=rated.length;$('averageRating').textContent=rated.length?(rated.reduce((s,a)=>s+a.rating,0)/rated.length).toFixed(1):'—';
 $('ratedList').innerHTML=rated.map(a=>`<div class="rated-item"><img src="${esc(a.image)}" alt=""><div><strong>${esc(a.title)}</strong><small>${esc(a.format)} · ${esc(a.year)}</small></div><b>${a.rating}/10</b></div>`).join('');
 $('ratingsEmpty').classList.toggle('hidden',rated.length!==0);
}
function renderStats(){
 const all=Object.values(db.items),watched=all.filter(a=>a.status==='watched'),unwatched=all.filter(a=>a.status==='unwatched'),rated=watched.filter(a=>a.rating),avg=rated.length?(rated.reduce((s,a)=>s+a.rating,0)/rated.length).toFixed(1):'—',pct=all.length?Math.round(watched.length/all.length*100):0;
 $('statTotal').textContent=all.length;$('statWatched').textContent=watched.length;$('statUnwatched').textContent=unwatched.length;$('statAverage').textContent=avg;$('progressLabel').textContent=pct+'%';$('progressBar').style.width=pct+'%';
}
function renderAll(){renderLibrary();renderRatings();renderStats()}
function switchView(name){document.querySelectorAll('.view').forEach(v=>v.classList.toggle('active',v.id==='view-'+name));document.querySelectorAll('.nav-item').forEach(b=>b.classList.toggle('active',b.dataset.view===name));if(name==='library')renderLibrary()}
document.querySelectorAll('.nav-item').forEach(b=>b.addEventListener('click',()=>switchView(b.dataset.view)));
document.querySelectorAll('.segment').forEach(b=>b.addEventListener('click',()=>{filter=b.dataset.filter;document.querySelectorAll('.segment').forEach(x=>x.classList.toggle('active',x===b));renderLibrary()}));
$('randomBtn').addEventListener('click',randomAnime);$('watchedBtn').addEventListener('click',()=>saveStatus('watched'));$('unwatchedBtn').addEventListener('click',()=>saveStatus('unwatched'));
$('ratingInput').addEventListener('input',e=>$('ratingValue').textContent=e.target.value+'/10');$('saveRatingBtn').addEventListener('click',saveRating);
$('librarySearch').addEventListener('input',renderLibrary);
$('libraryGrid').addEventListener('click',e=>{const b=e.target.closest('button[data-action]');if(b)setStatus(b.dataset.id,b.dataset.action)});
$('refreshBtn').addEventListener('click',()=>{if(current)randomAnime();else toast('Nhấn Random Anime để khám phá nhé')});
$('exportBtn').addEventListener('click',()=>{const blob=new Blob([JSON.stringify(db,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='soraphine-anime-backup.json';a.click();URL.revokeObjectURL(a.href);toast('Đã xuất bản sao lưu')});
renderAll();
if('serviceWorker'in navigator && location.protocol.startsWith('http'))navigator.serviceWorker.register('./sw.js').catch(()=>{});
