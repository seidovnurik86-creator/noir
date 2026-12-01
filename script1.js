
const $ = s => document.querySelector(s);
let tracks = [], current = -1, query = '', activeFilter = 'all', searchController = null, searchSequence = 0, shuffleOn = false, repeatMode = 'all';
const audio = new Audio(); audio.preload = 'none';
let suggestTimer = null, suggestController = null, suggestItems = [], suggestIndex = -1, suggestSeq = 0;
audio.addEventListener('timeupdate', updateProgress);
audio.addEventListener('ended', advanceOnEnded);
audio.addEventListener('play', () => $('#toggleBtn').textContent = '❚❚');
audio.addEventListener('pause', () => $('#toggleBtn').textContent = '▶');
function esc(s='') { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function fmt(sec) { if (!Number.isFinite(sec)) return '0:00'; return `${Math.floor(sec/60)}:${String(Math.floor(sec%60)).padStart(2,'0')}`; }
function renderQueue() {
  const box = $('#queueList'); if (!box) return;
  $('#queueCount').textContent = `${tracks.length} tracks`;
  if (!tracks.length) { box.innerHTML = '<div class="queue-empty">Search tracks to build your queue.</div>'; return; }
  box.innerHTML = '';
  tracks.forEach((t, i) => {
    const item = document.createElement('button'); item.type = 'button'; item.className = `queue-item${i === current ? ' current' : ''}`;
    const img = esc(t.album_image || '');
    item.innerHTML = `<img src="${img}" alt="" onerror="this.removeAttribute('src')"><div><div class="queue-item-title">${esc(t.name || 'Untitled')}</div><div class="queue-item-artist">${esc(t.artist_name || 'Unknown artist')}</div></div><span class="queue-item-time">${fmt(Number(t.duration)||0)}</span>`;
    item.addEventListener('click', () => play(i)); box.appendChild(item);
  });
}
function isDownloadable(t) { return !!(t.audiodownload_allowed && t.audiodownload && t.source === 'Jamendo'); }
function render(list, label) {
  const visible = activeFilter === 'download' ? list.filter(isDownloadable) : list;
  $('#listTitle').textContent = label; $('#count').textContent = `${visible.length} results`;
  $('#filters').hidden = true;
  const out = $('#results'); out.innerHTML = '';
  if (!visible.length) { out.innerHTML = `<div class="empty">${activeFilter === 'download' ? 'No MP3 downloads are available for this search.' : 'No matches. Try another query.'}</div>`; return; }
  visible.forEach((t, i) => {
    const el = document.createElement('article'); el.className = 'row';
    const cover = esc(t.album_image || t.image || '');
    const canDownload = isDownloadable(t);
    const year = t.release_year ? ` · ${esc(t.release_year)}` : '';
    const genre = t.genre ? ` · ${esc(t.genre)}` : '';
    const source = esc(t.source || 'Catalog');
    const audioLabel = t.youtubeId ? 'YouTube Music' : (t.audio ? 'Preview available' : 'No preview');
    el.innerHTML = `<img class="cover" loading="lazy" src="${cover}" alt="Album cover" onerror="this.onerror=null;this.removeAttribute('src');"> <div><div class="title">${esc(t.name || 'Untitled')}</div><div class="sub">${esc(t.artist_name || 'Unknown artist')} · ${esc(t.album_name || 'Single')}</div><div class="detail"><span class="source-pill">${source}</span>${year}${genre} · ${audioLabel}${canDownload ? ' · MP3 download' : ''}</div></div><div class="actions"><span class="duration">${fmt(Number(t.duration)||0)}</span><button class="btn play" title="Play" aria-label="Play" ${(t.audio || t.youtubeId) ? '' : 'disabled'}>▶</button>${canDownload ? '<button class="btn download" title="Download MP3 with tags and cover" aria-label="Download MP3">↓</button>' : ''}</div>`;
    el.querySelector('.play').onclick = () => play(tracks.indexOf(t));
    const dl = el.querySelector('.download'); if (dl) dl.onclick = () => downloadTrack(t, dl);
    out.appendChild(el);
  });
}
function closeSuggestions() { $('#suggestions').hidden = true; $('#searchInput').setAttribute('aria-expanded', 'false'); suggestIndex = -1; }
function drawSuggestions(items) {
  suggestItems = items || []; suggestIndex = -1;
  const box = $('#suggestions'); box.innerHTML = '';
  if (!suggestItems.length) return closeSuggestions();
  suggestItems.forEach((item, index) => {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'suggestion'; button.setAttribute('role', 'option');
    const cover = esc(item.cover || '');
    button.innerHTML = `<img src="${cover}" alt="" loading="lazy" onerror="this.removeAttribute('src')"><div><div class="suggestion-title">${esc(item.title)}</div><div class="suggestion-sub">${esc(item.artist)} · ${esc(item.album)}</div></div>`;
    button.addEventListener('mousedown', event => { event.preventDefault(); chooseSuggestion(index); });
    box.appendChild(button);
  });
  box.hidden = false; $('#searchInput').setAttribute('aria-expanded', 'true');
}
function highlightSuggestion(index) {
  suggestIndex = index;
  [...$('#suggestions').children].forEach((el, i) => el.classList.toggle('active', i === index));
}
function chooseSuggestion(index) {
  const item = suggestItems[index]; if (!item) return;
  $('#searchInput').value = item.query; closeSuggestions(); search(item.query);
}
async function loadSuggestions(value) {
  const q = value.trim(); const seq = ++suggestSeq;
  if (suggestController) suggestController.abort();
  if (q.length < 2) return closeSuggestions();
  suggestController = new AbortController();
  try {
    const response = await fetch(`/api/suggest?q=${encodeURIComponent(q)}`, { signal: suggestController.signal });
    const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Suggestions failed');
    if (seq !== suggestSeq || $('#searchInput').value.trim() !== q) return;
    drawSuggestions(data.suggestions || []);
  } catch (error) { if (error.name !== 'AbortError' && seq === suggestSeq) closeSuggestions(); }
}
async function search(q) {
  if (!q.trim()) return; query = q.trim(); const thisSearch = ++searchSequence;
  if (searchController) searchController.abort(); searchController = new AbortController();
  $('#searchBtn').disabled = true; $('#searchBtn').textContent = '…'; $('#status').textContent = 'Searching music catalog…'; $('#count').textContent = 'Searching';
  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`, { signal: searchController.signal });
    const data = await res.json(); if (!res.ok) throw new Error(data.error || 'Search failed');
    if (thisSearch !== searchSequence) return;
    tracks = data.results || [];
    activeFilter = 'all'; document.querySelectorAll('.filter').forEach(b => b.classList.toggle('active', b.dataset.filter === activeFilter));
    render(tracks, `Search: ${query}`); renderQueue(); const dlCount = tracks.filter(isDownloadable).length; const partial = (data.warnings || []).length ? ` Partial results: ${(data.warnings || []).join(', ')}.` : ''; $('#status').textContent = `Found ${tracks.length} YouTube Music results.${partial}`;
  } catch (e) { if (e.name === 'AbortError' || thisSearch !== searchSequence) return; $('#results').innerHTML = `<div class="empty">${esc(e.message || 'Search connection failed. Try again.')}</div>`; $('#count').textContent = 'Error'; $('#status').textContent = 'Could not reach the catalog. Check your connection and try again.'; }
  finally { if (thisSearch === searchSequence) { $('#searchBtn').disabled = false; $('#searchBtn').textContent = 'SEARCH'; } }
}
function play(i) {
  const t = tracks[i]; if (!t?.audio && !t?.youtubeId) { $('#status').textContent = 'Playback is unavailable for this track.'; return; }
  current = i; renderQueue();
  audio.pause(); audio.removeAttribute('src'); audio.load();
  audio.src = t.youtubeId ? `/api/stream/${encodeURIComponent(t.youtubeId)}` : t.audio;
  audio.load();
  audio.play().then(() => { $('#status').textContent = t.youtubeId ? 'Playing YouTube Music audio stream.' : 'Playing preview.'; }).catch(error => { $('#toggleBtn').textContent = '▶'; $('#expandedToggle').textContent = '▶'; $('#status').textContent = error?.message || 'Playback failed. Try this track again.'; });
  $('#nowCover').src = t.album_image || t.image || ''; $('#nowCover').onerror = () => { $('#nowCover').removeAttribute('src'); }; $('#nowTitle').textContent = t.name || 'Track'; $('#nowArtist').textContent = t.artist_name || ''; $('#expandedCover').src = t.album_image || t.image || ''; $('#expandedTitle').textContent = t.name || 'Track'; $('#expandedArtist').textContent = t.artist_name || ''; $('#toggleBtn').textContent = '❚❚'; $('#expandedToggle').textContent = '❚❚';
  $('#total').textContent = fmt(Number(t.duration) || audio.duration); $('#status').textContent = t.youtubeId ? 'Connecting to YouTube audio…' : 'Connecting to audio preview…';
}
function updateProgress() { const pos = audio.currentTime || 0, d = audio.duration || Number(tracks[current]?.duration) || 0; const pct = d ? Math.max(0, Math.min(100, pos/d*100)) : 0; $('#elapsed').textContent = fmt(pos); $('#total').textContent = fmt(d); $('#progressFill').style.width = `${pct}%`; $('#expandedElapsed').textContent = fmt(pos); $('#expandedTotal').textContent = fmt(d); $('#expandedFill').style.width = `${pct}%`; $('#expandedToggle').textContent = $('#toggleBtn').textContent; }
function next() { if (!tracks.length) return; if (shuffleOn && tracks.length > 1) { let pick = current; while (pick === current) pick = Math.floor(Math.random() * tracks.length); play(pick); return; } if (current < tracks.length - 1) play(current + 1); else if (repeatMode === 'all') play(0); else { $('#toggleBtn').textContent = '▶'; audio.pause(); } }
function prev() { if (!tracks.length) return; if (current > 0) play(current - 1); else if (repeatMode === 'all') play(tracks.length - 1); else play(0); }
function advanceOnEnded() { if (repeatMode === 'one' && current >= 0) play(current); else next(); }
function updatePlaybackModes() { $('#shuffleBtn').classList.toggle('active', shuffleOn); $('#shuffleBtn').setAttribute('aria-pressed', String(shuffleOn)); $('#repeatBtn').classList.toggle('active', repeatMode !== 'off'); $('#repeatBtn').textContent = repeatMode === 'one' ? '↻¹' : '↻'; $('#repeatBtn').title = repeatMode === 'off' ? 'Repeat off' : repeatMode === 'one' ? 'Repeat one' : 'Repeat all'; }
function downloadTrack(t, button) {
  if (t.source !== 'Jamendo' || !t.audiodownload_allowed || !t.audiodownload) {
    $('#status').textContent = 'YouTube Music playback is available in the embedded player. Direct downloads are not offered for YouTube tracks.';
    return;
  }
  // Let the browser handle the file transfer directly. This avoids buffering the
  // entire MP3 in JS memory, which is especially helpful on Android devices.
  if (button) { button.disabled = true; button.textContent = '…'; }
  $('#status').textContent = 'Preparing MP3 with cover art and metadata…';
  const a = document.createElement('a');
  a.href = `/api/download/${encodeURIComponent(t.id)}`;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  $('#status').textContent = 'Download requested. The server will tag the MP3 and embed artwork when available.';
  if (button) setTimeout(() => { button.disabled = false; button.textContent = '↓'; }, 2500);
}
$('#searchForm').addEventListener('submit', e => { e.preventDefault(); closeSuggestions(); search($('#searchInput').value); });
$('#searchInput').addEventListener('input', () => { clearTimeout(suggestTimer); suggestTimer = setTimeout(() => loadSuggestions($('#searchInput').value), 280); });
$('#searchInput').addEventListener('keydown', e => { if ($('#suggestions').hidden) return; if (e.key === 'ArrowDown') { e.preventDefault(); highlightSuggestion(Math.min(suggestIndex + 1, suggestItems.length - 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); highlightSuggestion(Math.max(suggestIndex - 1, 0)); } else if (e.key === 'Enter' && suggestIndex >= 0) { e.preventDefault(); chooseSuggestion(suggestIndex); } else if (e.key === 'Escape') closeSuggestions(); });
document.addEventListener('click', e => { if (!e.target.closest('.search-wrap')) closeSuggestions(); });
$('#toggleBtn').onclick = () => { if (!audio.src) { if (current >= 0) play(current); else if (tracks.length) play(0); return; } audio.paused ? audio.play().catch(() => {}) : audio.pause(); };
$('#nextBtn').onclick = next; $('#prevBtn').onclick = prev; $('#shuffleBtn').onclick = () => { shuffleOn = !shuffleOn; updatePlaybackModes(); }; $('#repeatBtn').onclick = () => { repeatMode = repeatMode === 'all' ? 'one' : repeatMode === 'one' ? 'off' : 'all'; updatePlaybackModes(); }; updatePlaybackModes();
document.querySelectorAll('.filter').forEach(btn => btn.addEventListener('click', () => { activeFilter = btn.dataset.filter; document.querySelectorAll('.filter').forEach(b => b.classList.toggle('active', b === btn)); render(tracks, `Search: ${query}`); }));
function seekFromBar(e, bar) { const r = bar.getBoundingClientRect(), ratio = Math.max(0, Math.min(1, (e.clientX-r.left)/r.width)); if (audio.duration) audio.currentTime = ratio*audio.duration; }
$('#progress').onclick = e => seekFromBar(e, e.currentTarget); $('#expandedProgress').onclick = e => seekFromBar(e, e.currentTarget);
function openExpanded(){ renderQueue(); $('#playerOverlay').hidden=false; document.body.style.overflow='hidden'; }
function closeExpanded(){ $('#playerOverlay').hidden=true; document.body.style.overflow=''; }
$('#miniNow').onclick=openExpanded; $('#miniNow').onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openExpanded();}}; $('#closeExpanded').onclick=closeExpanded; $('#playerOverlay').addEventListener('click',e=>{if(e.target===$('#playerOverlay'))closeExpanded();}); document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('#playerOverlay').hidden)closeExpanded();});
$('#expandedToggle').onclick=()=>$('#toggleBtn').click(); $('#expandedNext').onclick=next; $('#expandedPrev').onclick=prev; $('#expandedShuffle').onclick=()=>$('#shuffleBtn').click(); $('#expandedRepeat').onclick=()=>$('#repeatBtn').click(); setInterval(updateProgress,500);
