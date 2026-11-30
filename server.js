import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { embedId3v23, imageMime, isMp3 } from './id3.js';
import { trackFingerprint, rankTracks } from './search-utils.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const JAMENDO_CLIENT_ID = process.env.JAMENDO_CLIENT_ID || '709fa152';
const SEARCH_CACHE_TTL = 60_000;
const searchCache = new Map();
const rateBuckets = new Map();


function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
  res.end(body);
}
function rateLimit(req, res, bucketName, limit, windowMs = 60_000) {
  const ip = req.socket.remoteAddress || 'unknown';
  const key = `${bucketName}:${ip}`;
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.startedAt >= windowMs) bucket = { startedAt: now, count: 0 };
  bucket.count++; rateBuckets.set(key, bucket);
  if (bucket.count > limit) {
    res.writeHead(429, { 'Retry-After': String(Math.max(1, Math.ceil((windowMs - (now - bucket.startedAt)) / 1000))), 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Too many requests. Please wait a moment and retry.' }));
    return false;
  }
  return true;
}
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets) if (now - bucket.startedAt > 120_000) rateBuckets.delete(key);
}, 60_000).unref();
function cleanQuery(value) { return String(value || '').trim().replace(/\s+/g, ' ').slice(0, 120); }
function getCached(key) {
  const value = searchCache.get(key);
  if (!value || Date.now() - value.createdAt > SEARCH_CACHE_TTL) { if (value) searchCache.delete(key); return null; }
  return value.data;
}
function setCached(key, data) {
  searchCache.set(key, { createdAt: Date.now(), data });
  if (searchCache.size > 200) searchCache.delete(searchCache.keys().next().value);
}
async function jamendo(params) {
  const url = new URL('https://api.jamendo.com/v3.0/tracks/');
  const defaults = { client_id: JAMENDO_CLIENT_ID, format: 'json', limit: '30', audioformat: 'mp32', audiodlformat: 'mp32', imagesize: '600', include: 'licenses,musicinfo' };
  Object.entries({ ...defaults, ...params }).forEach(([k, v]) => url.searchParams.set(k, v));
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(`Jamendo returned ${response.status}`);
  const data = await response.json();
  if (data.headers?.status !== 'success') throw new Error(data.headers?.error_message || 'Jamendo catalog error');
  return data.results || [];
}
async function itunesSearch(query) {
  const url = new URL('https://itunes.apple.com/search');
  url.searchParams.set('term', query); url.searchParams.set('entity', 'song'); url.searchParams.set('limit', '25'); url.searchParams.set('media', 'music');
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`iTunes returned ${response.status}`);
  const data = await response.json();
  return (data.results || []).map(t => ({
    id: `itunes-${t.trackId}`, source: 'iTunes Preview', name: t.trackName, artist_name: t.artistName,
    album_name: t.collectionName || 'Single', album_image: (t.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
    duration: Math.round((t.trackTimeMillis || 0) / 1000), audio: t.previewUrl || null, preview_available: Boolean(t.previewUrl),
    audiodownload_allowed: false, audiodownload: null, release_year: t.releaseDate ? String(t.releaseDate).slice(0, 4) : null, genre: t.primaryGenreName || null
  }));
}
const YTM_SEARCH_URL = 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false';
async function youtubeMusicSearch(query) {
  const body = { query, context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20261120.01.00', hl: 'en', gl: 'US' } } };
  const response = await fetch(YTM_SEARCH_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Origin': 'https://music.youtube.com', 'Referer': 'https://music.youtube.com/', 'User-Agent': 'Mozilla/5.0' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`YouTube Music search returned ${response.status}`);
  const data = await response.json();
  const tracks = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.musicResponsiveListItemRenderer || node.musicTwoRowItemRenderer || node.videoRenderer) {
      const r = node.musicResponsiveListItemRenderer || node.musicTwoRowItemRenderer || node.videoRenderer;
      const flex = r.flexColumns || [];
      const titleRuns = flex[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || r.title?.runs || [];
      const title = titleRuns.map(x => x.text || '').join('').trim() || r.title?.simpleText || '';
      const secondRuns = flex[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
      const meta = secondRuns.map(x => x.text || '').join('').trim();
      const artists = (r.subtitle?.runs || secondRuns).filter(x => x.navigationEndpoint?.browseEndpoint || x.text).map(x => x.text || '').filter(Boolean);
      const artist = artists.filter(x => !/^\d{1,2}:\d{2}$/.test(x)).slice(0, 3).join(', ') || meta;
      const album = artists.length > 2 ? artists.at(-1) : 'YouTube Music';
      const durationText = Array.isArray(r.lengthText?.runs) ? r.lengthText.runs.map(x=>x.text||'').join('') : (r.lengthText?.simpleText || r.lengthText || '');
      const dur = durationText.match(/(\d{1,2}:)?\d{1,2}:\d{2}/)?.[0] || durationText.match(/\d{1,2}:\d{2}/)?.[0] || '';
      const seconds = dur ? dur.split(':').map(Number).reduce((a,v)=>a*60+v,0) : 0;
      const videoId = r.videoId || r.navigationEndpoint?.watchEndpoint?.videoId || r.navigationEndpoint?.watchEndpoint?.videoId;
      const thumbs = r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || r.thumbnail?.thumbnails || [];
      const thumb = thumbs.at(-1)?.url || '';
      if (title && videoId && !tracks.some(t=>t.youtubeId===videoId)) tracks.push({ id: `ytm-${videoId}`, youtubeId: videoId, source: 'YouTube Music', name: title, artist_name: artist, album_name: album, album_image: thumb, duration: seconds, audio: null, preview_available: true, audiodownload_allowed: false, audiodownload: null });
    }
    for (const [k,v] of Object.entries(node)) if (v && typeof v === 'object') walk(v);
  };
  walk(data);
  return tracks.slice(0, 35);
}
async function suggestApi(req, res, query) {
  if (!rateLimit(req, res, 'suggest', 45)) return;
  const q = cleanQuery(query);
  if (q.length < 2) return sendJson(res, 200, { suggestions: [] });
  const key = `suggest:${q.toLowerCase()}`;
  const cached = getCached(key);
  if (cached) return sendJson(res, 200, { suggestions: cached, cached: true, catalogs: ['YouTube Music', 'Jamendo', 'iTunes'] });
  const [yr, jr, ir] = await Promise.allSettled([youtubeMusicSearch(q), jamendo({ search: q, limit: '8' }), itunesSearch(q)]);
  const suggestions = [];
  const seen = new Set();
  const add = (track) => {
    const title = String(track?.name || '').trim();
    const artist = String(track?.artist_name || '').trim();
    if (!title) return;
    const fingerprint = trackFingerprint({ name: title, artist_name: artist });
    if (seen.has(fingerprint)) return;
    seen.add(fingerprint);
    suggestions.push({
      title, artist, album: String(track.album_name || 'Single'),
      cover: String(track.album_image || track.image || ''),
      source: String(track.source || 'Catalog'),
      query: `${title} ${artist}`.trim()
    });
  };
  if (yr.status === 'fulfilled') yr.value.forEach(add);
  if (jr.status === 'fulfilled') jr.value.forEach(track => add({ ...track, source: 'Jamendo' }));
  if (ir.status === 'fulfilled') ir.value.forEach(add);
  // Rank mixed-source suggestions by the user's actual query instead of
  // preserving the source order (which otherwise favors whichever API is first).
  const result = rankTracks(q, suggestions).slice(0, 7);
  if (!result.length && yr.status === 'rejected' && jr.status === 'rejected' && ir.status === 'rejected') return sendJson(res, 502, { error: 'Suggestion catalogs unavailable.' });
  setCached(key, result);
  sendJson(res, 200, { suggestions: result, catalogs: [yr.status === 'fulfilled' ? 'YouTube Music' : null, jr.status === 'fulfilled' ? 'Jamendo' : null, ir.status === 'fulfilled' ? 'iTunes' : null].filter(Boolean) });
}
async function searchApi(req, res, query) {
  if (!rateLimit(req, res, 'search', 30)) return;
  const q = cleanQuery(query);
  if (!q) return sendJson(res, 400, { error: 'Enter a song or artist to search.' });
  const key = q.toLowerCase(); const cached = getCached(key);
  if (cached) return sendJson(res, 200, { results: cached, cached: true, catalogs: ['YouTube Music', 'Jamendo', 'iTunes'] });
  const [yr, jr, ir] = await Promise.allSettled([youtubeMusicSearch(q), jamendo({ search: q }), itunesSearch(q)]);
  const ytTracks = yr.status === 'fulfilled' ? yr.value : [];
  const jamTracks = jr.status === 'fulfilled' ? jr.value.map(t => ({ ...t, source: 'Jamendo', preview_available: Boolean(t.audio), release_year: t.releasedate ? String(t.releasedate).slice(0, 4) : null, genre: t.musicinfo?.tags?.genres?.[0] || null })) : [];
  const itTracks = ir.status === 'fulfilled' ? ir.value : [];
  const seen = new Set();
  const deduped = [...ytTracks, ...jamTracks, ...itTracks].filter(t => {
    const fingerprint = trackFingerprint(t);
    if (seen.has(fingerprint)) return false; seen.add(fingerprint); return true;
  });
  const results = rankTracks(q, deduped).slice(0, 45);
  if (!results.length && yr.status === 'rejected' && jr.status === 'rejected' && ir.status === 'rejected') return sendJson(res, 502, { error: 'Both music catalogs are temporarily unavailable. Please try again.' });
  setCached(key, results);
  const catalogs = [yr.status === 'fulfilled' ? 'YouTube Music' : null, jr.status === 'fulfilled' ? 'Jamendo' : null, ir.status === 'fulfilled' ? 'iTunes' : null].filter(Boolean);
  const warnings = [yr.status === 'rejected' ? 'YouTube Music unavailable' : null, jr.status === 'rejected' ? 'Jamendo unavailable' : null, ir.status === 'rejected' ? 'iTunes unavailable' : null].filter(Boolean);
  sendJson(res, 200, { results, cached: false, catalogs, warnings });
}
const JAMENDO_AUDIO_HOSTS = ['jamendo.com'];
const JAMENDO_IMAGE_HOSTS = ['jamendo.com', 'imgjam.com'];
function hostAllowed(host, domains) { return domains.some(d => host === d || host.endsWith(`.${d}`)); }
async function fetchSafe(urlString, { maxRedirects = 5, timeoutMs = 25_000, image = false } = {}) {
  let url = new URL(urlString);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (url.protocol !== 'https:' || !hostAllowed(url.hostname, image ? JAMENDO_IMAGE_HOSTS : JAMENDO_AUDIO_HOSTS)) throw new Error('Rejected URL host');
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    if (!location) return response;
    if (response.body) await response.body.cancel().catch(() => {});
    if (hop === maxRedirects) throw new Error('Redirect limit exceeded');
    url = new URL(location, url);
  }
  throw new Error('Redirect limit exceeded');
}
async function bufferLimited(response, limitBytes, label) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > limitBytes) throw new Error(`${label} too large`);
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader(); const chunks = []; let size = 0;
  while (true) {
    const { done, value } = await reader.read(); if (done) break;
    size += value.byteLength; if (size > limitBytes) { await reader.cancel(); throw new Error(`${label} too large`); }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, size);
}
function safeName(s) { return String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 120) || 'NOIR-track'; }
async function downloadApi(req, res, id) {
  if (!rateLimit(req, res, 'download', 6)) return;
  if (!/^\d{1,12}$/.test(id)) return sendJson(res, 400, { error: 'Invalid track ID.' });
  try {
    const found = await jamendo({ id, limit: '1' }); const track = found[0];
    if (!track?.audiodownload_allowed || !track.audiodownload) return sendJson(res, 403, { error: 'Downloads are not enabled by this artist for this track.' });
    const audioRes = await fetchSafe(track.audiodownload, { timeoutMs: 30_000 });
    if (!audioRes.ok) return sendJson(res, 502, { error: 'Audio source download failed.' });
    const ct = (audioRes.headers.get('content-type') || '').toLowerCase(); if (ct && !ct.includes('audio') && !ct.includes('octet-stream')) return sendJson(res, 502, { error: 'Source did not return audio.' });
    const mp3 = await bufferLimited(audioRes, 50 * 1024 * 1024, 'Audio'); if (!isMp3(mp3)) return sendJson(res, 502, { error: 'Source audio is not MP3.' });
    let cover = null;
    if (track.album_image) { try { const imageUrl = new URL(track.album_image); if (hostAllowed(imageUrl.hostname, JAMENDO_IMAGE_HOSTS)) { const imageRes = await fetchSafe(imageUrl, { timeoutMs: 10_000, image: true }); if (imageRes.ok) cover = await bufferLimited(imageRes, 8 * 1024 * 1024, 'Artwork'); if (cover && !imageMime(cover)) cover = null; } } catch { cover = null; } }
    const tagged = embedId3v23(mp3, track, cover);
    const filename = safeName(`${track.artist_name || 'Artist'} - ${track.name || 'Track'}`) + '.mp3';
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`, 'Content-Length': tagged.length, 'Cache-Control': 'no-store' }); res.end(tagged);
  } catch (e) { console.error('Download error:', e?.message || e); sendJson(res, 502, { error: 'Download processing failed. Try again.' }); }
}
const mimeTypes = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.svg':'image/svg+xml', '.ico':'image/x-icon' };
async function serveStatic(req, res, pathname, headOnly = false) {
  let decoded; try { decoded = decodeURIComponent(pathname); } catch { res.writeHead(400); return res.end('Bad URL'); }
  if (decoded === '/') decoded = '/index.html';
  const target = path.resolve(ROOT, '.' + decoded);
  if (!target.startsWith(ROOT + path.sep) && target !== ROOT) { res.writeHead(403); return res.end('Forbidden'); }
  try { const stat = await fs.stat(target); if (!stat.isFile()) { res.writeHead(404); return res.end('Not found'); }
    const data = await fs.readFile(target); res.writeHead(200, { 'Content-Type': mimeTypes[path.extname(target)] || 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': process.env.NODE_ENV === 'production' ? 'public, max-age=3600' : 'no-store' }); if (headOnly) res.end(); else res.end(data);
  } catch { res.writeHead(404); res.end('Not found'); }
}
const server = http.createServer(async (req, res) => {
  // Lightweight security headers for both the app shell and API responses.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed.' });
    if (req.method === 'HEAD') {
      if (url.pathname === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(); }
      if (url.pathname.startsWith('/api/')) { res.writeHead(405); return res.end(); }
      return await serveStatic(req, res, url.pathname, true);
    }
    if (url.pathname === '/health') return sendJson(res, 200, { ok: true, service: 'NOIR', version: '1.0.0' });
    if (url.pathname === '/api/search') return await searchApi(req, res, url.searchParams.get('q'));
    if (url.pathname === '/api/suggest') return await suggestApi(req, res, url.searchParams.get('q'));
    const match = url.pathname.match(/^\/api\/download\/([^/]+)$/); if (match) return await downloadApi(req, res, match[1]);
    await serveStatic(req, res, url.pathname);
  } catch (err) { console.error('Server error:', err?.message || err); if (!res.headersSent) sendJson(res, 500, { error: 'Unexpected server error.' }); else res.end(); }
});
server.listen(PORT, () => console.log(`NOIR listening on http://localhost:${PORT}`));
