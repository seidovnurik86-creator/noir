import test from 'node:test';
import assert from 'node:assert/strict';
import { embedId3v23, imageMime, isMp3 } from './id3.js';

test('recognizes ID3-prefixed and MPEG frame MP3 data', () => {
  assert.equal(isMp3(Buffer.from('ID3\u0003\u0000\u0000\u0000\u0000\u0000\u0000')), true);
  assert.equal(isMp3(Buffer.from([0xff, 0xfb, 0x90, 0x64])), true);
  assert.equal(isMp3(Buffer.from('not audio')), false);
});

test('identifies supported artwork signatures', () => {
  assert.equal(imageMime(Buffer.from([0xff, 0xd8, 0xff, 0x00])), 'image/jpeg');
  assert.equal(imageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47])), 'image/png');
  assert.equal(imageMime(Buffer.from('RIFF0000WEBP')), 'image/webp');
  assert.equal(imageMime(Buffer.from('fake image')), null);
});

test('adds ID3v2.3 metadata and artwork without corrupting MP3 payload', () => {
  const mp3 = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x11, 0x22]);
  const track = { name: 'Tést Track', artist_name: 'Artist', album_name: 'Album', release_year: '2024', genre: 'Electronic' };
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);
  const tagged = embedId3v23(mp3, track, png);
  assert.equal(tagged.subarray(0, 3).toString(), 'ID3');
  assert.equal(tagged[3], 3); // ID3v2.3
  assert.ok(tagged.includes(Buffer.from('TIT2')));
  assert.ok(tagged.includes(Buffer.from('TPE1')));
  assert.ok(tagged.includes(Buffer.from('TALB')));
  assert.ok(tagged.includes(Buffer.from('TYER')));
  assert.ok(tagged.includes(Buffer.from('TCON')));
  assert.ok(tagged.includes(Buffer.from('APIC')));
  assert.ok(tagged.subarray(-mp3.length).equals(mp3));
});

import { trackFingerprint } from './search-utils.js';

test('deduplicates tracks using Unicode-aware title and artist fingerprints', () => {
  assert.equal(trackFingerprint({ name: 'Песня', artist_name: 'Исполнитель' }), trackFingerprint({ name: 'Песня', artist_name: 'Исполнитель' }));
  assert.notEqual(trackFingerprint({ name: 'Песня', artist_name: 'Исполнитель' }), trackFingerprint({ name: '歌', artist_name: '歌手' }));
  assert.equal(trackFingerprint({ name: 'Beyoncé - Halo', artist_name: 'Beyoncé' }), trackFingerprint({ name: 'beyoncé halo', artist_name: 'BEYONCÉ' }));
});

test('ranks exact title and artist matches above loose catalog matches', async () => {
  const { rankTracks } = await import('./search-utils.js');
  const list = [
    { name: 'Halo Live', artist_name: 'Cover Artist' },
    { name: 'Halo', artist_name: 'Beyoncé' },
    { name: 'Halo (Remix)', artist_name: 'DJ Example' },
    { name: 'Heaven', artist_name: 'Halo Band' }
  ];
  const ranked = rankTracks('Halo', list);
  assert.equal(ranked[0].name, 'Halo');
  assert.equal(ranked[1].name, 'Halo Live');
});

test('ranking matches multilingual and multiword queries without dropping results', async () => {
  const { rankTracks } = await import('./search-utils.js');
  const list = [
    { name: 'Зима', artist_name: 'Смысловые Галлюцинации' },
    { name: 'Песня', artist_name: 'Певец' },
    { name: 'Winter Song', artist_name: 'Other' }
  ];
  const ranked = rankTracks('Смысловые Галлюцинации', list);
  assert.equal(ranked[0].name, 'Зима');
  assert.equal(ranked.length, list.length);
});


test('ranks suggestion-shaped results by title, artist and album relevance', async () => {
  const { rankTracks } = await import('./search-utils.js');
  const list = [
    { title: 'Halo Live', artist: 'Cover Artist', album: 'Live' },
    { title: 'Halo', artist: 'Beyoncé', album: 'I Am... Sasha Fierce' },
    { title: 'Halo', artist: 'Halo Band', album: 'Demo' },
    { title: 'Heaven', artist: 'Beyoncé', album: 'Halo' }
  ];
  const ranked = rankTracks('Halo Beyoncé', list);
  assert.equal(ranked[0].title, 'Halo');
  assert.equal(ranked[0].artist, 'Beyoncé');
});
