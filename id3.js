export function isMp3(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 4 && (
    buf.subarray(0, 3).toString('ascii') === 'ID3' ||
    (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
  );
}
export function imageMime(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 4 && buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}
function synchsafe(n) { return Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]); }
function frame(id, payload) {
  const size = Buffer.alloc(4); size.writeUInt32BE(payload.length);
  return Buffer.concat([Buffer.from(id, 'ascii'), size, Buffer.from([0, 0]), payload]);
}
function textFrame(id, value) {
  if (value === undefined || value === null || value === '') return null;
  // ID3v2.3 encoding 1: UTF-16 with BOM, preserving non-Latin artist/title names.
  return frame(id, Buffer.concat([Buffer.from([1]), Buffer.from('\uFEFF' + String(value), 'utf16le')]));
}
export function embedId3v23(mp3, track, cover = null) {
  const frames = [
    textFrame('TIT2', track.name),
    textFrame('TPE1', track.artist_name),
    textFrame('TALB', track.album_name),
    textFrame('TPE2', track.artist_name),
    textFrame('TYER', track.releasedate ? String(track.releasedate).slice(0, 4) : track.release_year),
    textFrame('TCON', track.musicinfo?.tags?.genres?.[0] || track.genre)
  ].filter(Boolean);
  if (cover) {
    const mime = imageMime(cover);
    if (mime) frames.push(frame('APIC', Buffer.concat([Buffer.from([0]), Buffer.from(mime, 'latin1'), Buffer.from([0, 3, 0]), cover])));
  }
  const body = Buffer.concat(frames);
  return Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0]), synchsafe(body.length), body, mp3]);
}
