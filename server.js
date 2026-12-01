import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Innertube, Platform, UniversalCache } from 'youtubei.js';
import { Quality, Ytdl, chooseFormat } from '@distube/ytdl-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_PATH = path.join(__dirname, '.obsidian-config.json');

// Интерпретатор для расшифровки потоков в youtubei.js
Platform.shim.eval = async (data, env) => {
  const properties = [];
  if (env?.n) properties.push(`n: exportedVars.nFunction(${JSON.stringify(env.n)})`);
  if (env?.sig) properties.push(`sig: exportedVars.sigFunction(${JSON.stringify(env.sig)})`);
  const code = properties.length
    ? `${data.output}\nreturn { ${properties.join(', ')} };`
    : data.output;
  return new Function(code)();
};

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

// Настройки (GL, HL, Cookie)
function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    }
  } catch {
    // ignore
  }
  return { gl: 'US', hl: 'ru', cookie: '' };
}

function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
}

let appConfig = loadConfig();
let ytClient = null;
let ytdlClient = new Ytdl({
  cookie: appConfig.cookie || undefined,
  lang: appConfig.hl || 'ru',
  country: appConfig.gl || 'US'
});

// Кэш информации о потоках на 15 минут для мгновенной перемотки
const streamInfoCache = new Map();
const STREAM_CACHE_TTL = 15 * 60 * 1000;

async function getYT() {
  if (!ytClient) {
    ytClient = await Innertube.create({
      cache: new UniversalCache(true, path.join(__dirname, '.yt-cache')),
      lang: appConfig.hl || 'ru',
      location: appConfig.gl || 'US',
      cookie: appConfig.cookie || undefined
    });
  }
  return ytClient;
}

async function reinitClients(newConfig) {
  appConfig = { ...appConfig, ...newConfig };
  saveConfig(appConfig);
  ytClient = null;
  streamInfoCache.clear();
  ytdlClient = new Ytdl({
    cookie: appConfig.cookie || undefined,
    lang: appConfig.hl || 'ru',
    country: appConfig.gl || 'US'
  });
  await getYT();
}

// --- Вспомогательные функции нормализации ответов YouTube Music ---
function textOf(val) {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (typeof val.toString === 'function') {
    const s = val.toString();
    return s === '[object Object]' ? (val.text || '') : s;
  }
  return val.text || '';
}

function pickThumbnail(obj) {
  const candidates =
    obj?.thumbnails ||
    obj?.thumbnail?.contents ||
    obj?.thumbnail?.thumbnails ||
    obj?.thumbnail ||
    [];
  if (!Array.isArray(candidates) || candidates.length === 0) return '';
  const sorted = [...candidates].sort((a, b) => (b.width || 0) - (a.width || 0));
  let url = sorted[0]?.url || '';
  if (url.startsWith('//')) url = `https:${url}`;
  return url;
}

function parseDurationToSeconds(str) {
  if (!str || typeof str !== 'string') return 0;
  const parts = str.split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function extractArtists(item) {
  const list = [];
  if (Array.isArray(item?.artists)) {
    for (const a of item.artists) {
      const name = textOf(a?.name || a);
      if (name) {
        list.push({ name, id: a?.channel_id || a?.id || a?.endpoint?.payload?.browseId || '' });
      }
    }
  }
  if (list.length === 0 && item?.author) {
    const name = textOf(item.author?.name || item.author);
    if (name) {
      list.push({ name, id: item.author?.channel_id || item.author?.id || '' });
    }
  }
  return list;
}

function inferType(item) {
  const raw = (item?.item_type || item?.type || '').toLowerCase();
  if (['song', 'video', 'album', 'artist', 'playlist'].includes(raw)) return raw;
  const browseId = item?.endpoint?.payload?.browseId || item?.id || '';
  if (browseId.startsWith('MPRE') || browseId.startsWith('OLAK')) return 'album';
  if (browseId.startsWith('UC')) return 'artist';
  if (browseId.startsWith('VL') || browseId.startsWith('PL') || browseId.startsWith('RD')) return 'playlist';
  if (item?.video_id || item?.endpoint?.payload?.videoId) return 'song';
  return 'song';
}

function normalizeItem(item) {
  if (!item) return null;

  const type = inferType(item);
  const videoId =
    item.video_id ||
    item.endpoint?.payload?.videoId ||
    item.overlay?.content?.endpoint?.payload?.videoId ||
    (type === 'song' || type === 'video' ? item.id : '') ||
    '';

  let id =
    videoId ||
    item.endpoint?.payload?.browseId ||
    item.id ||
    '';

  if (type === 'playlist' && id.startsWith('VL')) {
    id = id.slice(2);
  }

  let title = textOf(item.title || item.name);
  if (!title && Array.isArray(item.flex_columns) && item.flex_columns[0]) {
    title = textOf(item.flex_columns[0].title);
  }
  if (!title || !id) return null;

  let artists = extractArtists(item);
  let subtitle = textOf(item.subtitle);

  if (!subtitle && Array.isArray(item.flex_columns) && item.flex_columns[1]) {
    subtitle = textOf(item.flex_columns[1].title);
  }
  if (artists.length === 0 && subtitle) {
    const firstPart = subtitle.split('•')[0]?.trim();
    if (firstPart && !/^\d+:\d+$/.test(firstPart)) {
      artists = [{ name: firstPart, id: '' }];
    }
  }

  const durationText = textOf(item.duration?.text || item.duration) || '';
  const durationSeconds =
    typeof item.duration?.seconds === 'number'
      ? item.duration.seconds
      : parseDurationToSeconds(durationText);

  const album = item.album
    ? { name: textOf(item.album.name || item.album), id: item.album.id || '' }
    : null;

  return {
    type,
    id,
    videoId: videoId || '',
    title,
    subtitle: subtitle || artists.map((a) => a.name).join(', '),
    artists,
    album,
    duration: durationText,
    durationSeconds,
    thumbnail: pickThumbnail(item)
  };
}

function normalizeShelves(sections = []) {
  const result = [];
  for (const sec of sections) {
    if (!sec) continue;
    const title = textOf(sec.header?.title || sec.title) || 'Рекомендации';
    const rawItems = sec.contents || sec.items || [];
    const items = rawItems.map(normalizeItem).filter(Boolean);
    if (items.length > 0) {
      result.push({ title, items });
    }
  }
  return result;
}

// --- API Маршруты ---

app.get('/api/settings', (req, res) => {
  res.json({
    gl: appConfig.gl,
    hl: appConfig.hl,
    hasCookie: Boolean(appConfig.cookie)
  });
});

app.post('/api/settings', async (req, res) => {
  try {
    const { gl, hl, cookie } = req.body || {};
    const next = {};
    if (typeof gl === 'string' && gl.trim()) next.gl = gl.trim().toUpperCase();
    if (typeof hl === 'string' && hl.trim()) next.hl = hl.trim().toLowerCase();
    if (typeof cookie === 'string') next.cookie = cookie.trim();
    await reinitClients(next);
    res.json({ ok: true, gl: appConfig.gl, hl: appConfig.hl, hasCookie: Boolean(appConfig.cookie) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/home', async (req, res) => {
  try {
    const yt = await getYT();
    const feed = await yt.music.getHomeFeed();
    let sections = normalizeShelves(feed?.sections || []);

    // Если гостевой фид пустоват, дополняем данными из Explore
    if (sections.length < 2) {
      const explore = await yt.music.getExplore();
      const expSections = normalizeShelves(explore?.sections || []);
      sections = [...sections, ...expSections];
    }

    res.json({ sections });
  } catch (err) {
    console.error('Home error:', err);
    res.status(500).json({ error: err.message || 'Не удалось загрузить главную ленту' });
  }
});

app.get('/api/explore', async (req, res) => {
  try {
    const yt = await getYT();
    const explore = await yt.music.getExplore();
    const sections = normalizeShelves(explore?.sections || []);
    res.json({ sections });
  } catch (err) {
    console.error('Explore error:', err);
    res.status(500).json({ error: err.message || 'Ошибка раздела Обзор' });
  }
});

app.get('/api/suggest', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ suggestions: [] });
    const yt = await getYT();
    const raw = await yt.music.getSearchSuggestions(q);
    const suggestions = [];
    for (const sec of raw || []) {
      for (const item of sec?.contents || []) {
        const s = textOf(item?.suggestion || item?.title || item?.query);
        if (s) suggestions.push(s);
      }
    }
    res.json({ suggestions: [...new Set(suggestions)].slice(0, 8) });
  } catch {
    res.json({ suggestions: [] });
  }
});

app.get('/api/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const type = String(req.query.type || 'all');
    if (!q) return res.json({ sections: [] });

    const yt = await getYT();
    const validTypes = ['song', 'video', 'album', 'artist', 'playlist'];
    const opts = validTypes.includes(type) ? { type } : undefined;
    const searchRes = await yt.music.search(q, opts);

    const sections = [];
    const candidateShelves = searchRes?.results || [];
    for (const shelf of candidateShelves) {
      const title = textOf(shelf?.header?.title || shelf?.title) || 'Результаты';
      const items = (shelf?.contents || []).map(normalizeItem).filter(Boolean);
      if (items.length > 0) sections.push({ title, items });
    }

    // Fallback для прямых списков (songs/albums/artists/playlists)
    if (sections.length === 0) {
      for (const key of ['songs', 'videos', 'albums', 'artists', 'playlists']) {
        const shelf = searchRes?.[key];
        const items = (shelf?.contents || shelf || []).map?.(normalizeItem).filter(Boolean) || [];
        if (items.length > 0) {
          sections.push({ title: key.toUpperCase(), items });
        }
      }
    }

    res.json({ sections });
  } catch (err) {
    console.error('Search error:', err);
    res.status(500).json({ error: err.message || 'Ошибка поиска' });
  }
});

app.get('/api/album/:id', async (req, res) => {
  try {
    const yt = await getYT();
    const album = await yt.music.getAlbum(req.params.id);
    const title = textOf(album?.header?.title) || 'Альбом';
    const subtitle = textOf(album?.header?.subtitle || album?.header?.strapline_text_one);
    const thumbnail = pickThumbnail(album?.header) || pickThumbnail(album?.background);
    const tracks = (album?.contents || [])
      .map((item) => {
        const norm = normalizeItem(item);
        if (norm && !norm.thumbnail) norm.thumbnail = thumbnail;
        if (norm && !norm.album) norm.album = { name: title, id: req.params.id };
        return norm;
      })
      .filter(Boolean);

    res.json({ id: req.params.id, title, subtitle, thumbnail, tracks });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Не удалось загрузить альбом' });
  }
});

app.get('/api/playlist/:id', async (req, res) => {
  try {
    const yt = await getYT();
    const playlist = await yt.music.getPlaylist(req.params.id);
    const title = textOf(playlist?.header?.title) || 'Плейлист';
    const subtitle = textOf(playlist?.header?.subtitle || playlist?.header?.description);
    const thumbnail = pickThumbnail(playlist?.header) || pickThumbnail(playlist?.background);
    const tracks = (playlist?.contents || playlist?.items || [])
      .map(normalizeItem)
      .filter(Boolean);

    res.json({ id: req.params.id, title, subtitle, thumbnail, tracks });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Не удалось загрузить плейлист' });
  }
});

app.get('/api/artist/:id', async (req, res) => {
  try {
    const yt = await getYT();
    const artist = await yt.music.getArtist(req.params.id);
    const name = textOf(artist?.header?.title) || 'Исполнитель';
    const subtitle = textOf(artist?.header?.subscription_button?.subscribe_accessibility_label || artist?.header?.description);
    const thumbnail = pickThumbnail(artist?.header);
    const sections = normalizeShelves(artist?.sections || []);
    res.json({ id: req.params.id, name, subtitle, thumbnail, sections });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Не удалось загрузить страницу исполнителя' });
  }
});

app.get('/api/upnext/:id', async (req, res) => {
  try {
    const yt = await getYT();
    const panel = await yt.music.getUpNext(req.params.id, true);
    const tracks = (panel?.contents || [])
      .map(normalizeItem)
      .filter((t) => t && t.videoId && t.videoId !== req.params.id);
    res.json({ tracks });
  } catch (err) {
    res.status(500).json({ error: err.message, tracks: [] });
  }
});

app.get('/api/library', async (req, res) => {
  if (!appConfig.cookie) {
    return res.json({ authenticated: false, sections: [] });
  }
  try {
    const yt = await getYT();
    const lib = await yt.music.getLibrary();
    const sections = normalizeShelves(lib?.sections || []);
    res.json({ authenticated: true, sections });
  } catch (err) {
    res.status(500).json({ authenticated: false, error: err.message, sections: [] });
  }
});

// Синхронизированные тексты песен (LRCLIB + fallback YouTube Music)
function parseLrc(lrcText) {
  if (!lrcText) return [];
  const lines = [];
  const regex = /\[(\d{2}):(\d{2})\.(\d{2,3})\](.*)/;
  for (const rawLine of lrcText.split('\n')) {
    const match = rawLine.match(regex);
    if (!match) continue;
    const min = Number(match[1]);
    const sec = Number(match[2]);
    const ms = match[3].length === 2 ? Number(match[3]) * 10 : Number(match[3]);
    const time = min * 60 + sec + ms / 1000;
    const text = match[4].trim();
    lines.push({ time, text: text || '♪' });
  }
  return lines;
}

app.get('/api/lyrics/:id', async (req, res) => {
  const { id } = req.params;
  const title = String(req.query.title || '').trim();
  const artist = String(req.query.artist || '').trim();
  const duration = Number(req.query.duration || 0);

  let synced = [];
  let plain = '';
  let source = '';

  // 1. Запрос к LRCLIB для получения LRC с таймкодами
  if (title && artist) {
    try {
      const params = new URLSearchParams({ track_name: title, artist_name: artist });
      if (duration > 0) params.set('duration', String(Math.round(duration)));
      const lrcRes = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
        headers: { 'User-Agent': 'ObsidianMusic/1.0 (https://github.com)' }
      });
      if (lrcRes.ok) {
        const data = await lrcRes.json();
        if (data?.syncedLyrics) {
          synced = parseLrc(data.syncedLyrics);
          source = 'LRCLIB (Synced)';
        }
        if (data?.plainLyrics) {
          plain = data.plainLyrics;
          if (!source) source = 'LRCLIB';
        }
      }
    } catch {
      // fallback ниже
    }
  }

  // 2. Fallback на нативные тексты YouTube Music
  if (synced.length === 0 && !plain) {
    try {
      const yt = await getYT();
      const ytLyrics = await yt.music.getLyrics(id);
      const text = textOf(ytLyrics?.description);
      if (text) {
        plain = text;
        source = textOf(ytLyrics?.footer) || 'YouTube Music';
      }
    } catch {
      // нет текста
    }
  }

  res.json({ synced, plain, source });
});

// Получение информации и формата аудио с кэшем
async function getAudioData(videoId) {
  const cached = streamInfoCache.get(videoId);
  if (cached && Date.now() - cached.createdAt < STREAM_CACHE_TTL) {
    return cached;
  }

  const info = await ytdlClient.getInfo(videoId);
  const format = chooseFormat(info.formats, {
    quality: Quality.HighestAudio,
    filter: { hasAudio: true, hasVideo: false }
  });

  const entry = { info, format, createdAt: Date.now() };
  streamInfoCache.set(videoId, entry);
  return entry;
}

// Потоковое аудио с поддержкой Range (перемотка)
app.get('/api/stream/:id', async (req, res) => {
  const videoId = req.params.id;
  try {
    const { info, format } = await getAudioData(videoId);
    const mimeType = (format.mimeType || 'audio/webm').split(';')[0];
    const totalSize = format.contentLength ? Number(format.contentLength) : null;
    const rangeHeader = req.headers.range;

    if (rangeHeader && totalSize && Number.isFinite(totalSize) && totalSize > 0) {
      const parts = rangeHeader.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10) || 0;
      const end = parts[1] ? Math.min(parseInt(parts[1], 10), totalSize - 1) : totalSize - 1;

      if (start >= totalSize) {
        return res.status(416).set('Content-Range', `bytes */${totalSize}`).end();
      }

      const chunkSize = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': mimeType,
        'Cache-Control': 'no-cache'
      });

      const stream = ytdlClient.download(info, {
        format,
        range: { start, end }
      });

      req.on('close', () => stream.destroy());
      stream.on('error', (err) => {
        console.error('Range stream error:', err.message);
        if (!res.headersSent) res.status(500).end();
        else res.end();
      });
      stream.pipe(res);
    } else {
      const headers = {
        'Content-Type': mimeType,
        'Cache-Control': 'no-cache'
      };
      if (totalSize && Number.isFinite(totalSize) && totalSize > 0) {
        headers['Content-Length'] = totalSize;
        headers['Accept-Ranges'] = 'bytes';
      }
      res.writeHead(200, headers);

      const stream = ytdlClient.download(info, { format });
      req.on('close', () => stream.destroy());
      stream.on('error', (err) => {
        console.error('Stream error:', err.message);
        if (!res.headersSent) res.status(500).end();
        else res.end();
      });
      stream.pipe(res);
    }
  } catch (err) {
    console.error('Stream setup failed:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: err.message || 'Не удалось получить аудиопоток' });
    }
  }
});

// Скачивание трека в офлайн (как в Metrolist)
app.get('/api/download/:id', async (req, res) => {
  const videoId = req.params.id;
  try {
    const { info, format } = await getAudioData(videoId);
    const mimeType = (format.mimeType || 'audio/webm').split(';')[0];
    const ext = mimeType.includes('mp4') ? 'm4a' : 'webm';
    const rawTitle = String(req.query.title || info.videoDetails?.title || videoId)
      .replace(/[<>:"/\\|?*]+/g, '_')
      .slice(0, 80);

    res.setHeader('Content-Type', mimeType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(`${rawTitle}.${ext}`)}`
    );
    if (format.contentLength) {
      res.setHeader('Content-Length', format.contentLength);
    }

    const stream = ytdlClient.download(info, { format });
    req.on('close', () => stream.destroy());
    stream.on('error', () => res.end());
    stream.pipe(res);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Ошибка скачивания' });
  }
});

app.listen(PORT, () => {
  console.log(`\n  ◆ OBSIDIAN MUSIC запущен: http://localhost:${PORT}\n`);
});
