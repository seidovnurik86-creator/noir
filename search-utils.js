function normalizeText(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

export function trackFingerprint(track) {
  const name = normalizeText(track?.name ?? track?.title);
  const artist = normalizeText(track?.artist_name ?? track?.artist);
  const fingerprint = `${name}|${artist}`;
  // Tracks with empty metadata must not all collapse into one duplicate.
  return fingerprint === '|' ? `id:${track?.id ?? 'unknown'}` : fingerprint;
}


/** Relevance ranking for mixed music-catalog results; stable for equal scores. */
export function rankTracks(query, tracks) {
  const q = normalizeText(query);
  if (!q) return [...tracks];
  const tokens = q.split(' ').filter(Boolean);
  const scored = tracks.map((track, index) => {
    const title = normalizeText(track?.name ?? track?.title);
    const artist = normalizeText(track?.artist_name ?? track?.artist);
    const album = normalizeText(track?.album_name ?? track?.album);
    const combined = `${title} ${artist} ${album}`.trim();
    let score = 0;
    if (title === q) score += 15;
    else if (title.startsWith(q)) score += 10;
    else if (title.includes(q)) score += 7;
    if (artist === q) score += 11;
    else if (artist.startsWith(q)) score += 8;
    else if (artist.includes(q)) score += 5;
    if (album === q) score += 3;
    else if (album.includes(q)) score += 1.5;
    let matched = 0;
    for (const token of tokens) {
      if (title.split(' ').includes(token)) { score += 4; matched++; }
      else if (title.includes(token)) { score += 2; matched++; }
      else if (artist.split(' ').includes(token)) { score += 3; matched++; }
      else if (artist.includes(token)) { score += 1.5; matched++; }
      else if (album.split(' ').includes(token)) { score += 1; matched++; }
      else if (combined.includes(token)) { score += 0.5; matched++; }
      else score -= 0.35;
    }
    if (tokens.length > 1 && matched === tokens.length) score += 2;
    if (track?.audiodownload_allowed && track?.audiodownload) score += 0.75;
    return { track, index, score };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map(item => item.track);
}
