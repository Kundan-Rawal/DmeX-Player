export interface ArtistProfile {
  id: string;
  name: string;
  localImagePath: string | null;
  trackIds: string[];
}

import { cleanMusicText } from './metadataCleaner';

// Preserve existing ASCII cache names; encode Unicode rather than collapsing every artist to underscores.
export const artistCacheKey = (name: string) => Array.from(name).map(char => {
  if (/[a-zA-Z0-9]/.test(char)) return char;
  return char.codePointAt(0)! > 127 ? `u${char.codePointAt(0)!.toString(16)}_` : '_';
}).join('');
const normalizeIdentity = (name: string) => name.normalize('NFKD')
  // Fold Latin accents, retaining meaningful vowel marks in Indic and other scripts.
  .replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFKC')
  .toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

const knownNames: { name: string; aliases: string[]; group?: boolean }[] = [
  { name: 'A. R. Rahman', aliases: ['AR Rahman', 'A.R. Rahman', 'A R Rahman'] },
  { name: 'S. P. Balasubrahmanyam', aliases: ['SP Balasubrahmanyam', 'S. P. Balasubramanyam', 'S. P. Balasubramaniam'] },
  { name: 'K. K.', aliases: ['KK', 'K.K.'] },
  { name: 'Vishal-Shekhar', aliases: ['Vishal & Shekhar', 'Vishal and Shekhar', 'Vishal Shekhar'], group: true },
  { name: 'Shankar-Ehsaan-Loy', aliases: ['Shankar, Ehsaan & Loy', 'Shankar Ehsaan Loy', 'Shankar Ehsaan and Loy'], group: true },
  { name: 'Laxmikant-Pyarelal', aliases: ['Laxmikant - Pyarelal', 'Laxmikant & Pyarelal', 'Laxmikant and Pyarelal'], group: true },
  { name: 'Salim-Sulaiman', aliases: ['Salim & Sulaiman', 'Salim and Sulaiman'], group: true },
  { name: 'AC/DC', aliases: ['ACDC'], group: true },
  { name: 'Earth, Wind & Fire', aliases: ['Earth Wind and Fire', 'Earth Wind & Fire'], group: true },
  { name: 'Simon & Garfunkel', aliases: ['Simon and Garfunkel'], group: true },
  { name: 'Florence + the Machine', aliases: ['Florence and the Machine'], group: true },
];
const aliases = new Map(knownNames.flatMap(profile => [profile.name, ...profile.aliases]
  .map(name => [normalizeIdentity(name), profile] as const)));
const identities = new Map<string, string>();
export const artistIdentity = (name: string) => {
  const cached = identities.get(name);
  if (cached !== undefined) return cached;
  const id = normalizeIdentity(cleanArtistString(name));
  const identity = aliases.has(id) ? normalizeIdentity(aliases.get(id)!.name) : id;
  if (identities.size >= 16384) identities.clear();
  identities.set(name, identity);
  return identity;
};
export const canonicalArtistName = (name: string) => {
  const cleaned = cleanArtistString(name);
  return aliases.get(normalizeIdentity(cleaned))?.name || cleaned;
};
export const cleanArtistString = (raw: string): string => {
  const decoded = (raw || '').replace(/&#(x[0-9a-f]+|\d+);/gi, (_, code: string) => {
    const value = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1),16) : Number(code);
    return value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : '';
  }).replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&apos;/gi, "'")
    .replace(/[\u200b\u200e\u200f\ufeff]/g, '');
  const cleaned = cleanMusicText(decoded.normalize('NFKC'));
  return !cleaned || /^(?:unknown(?: artist)?|<unknown>|n\/?a|none|-)$/i.test(cleaned) ? 'Unknown Artist' : cleaned;
};
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const protectedGroups = knownNames.filter(profile => profile.group).flatMap(group =>
  [group.name, ...group.aliases].sort((a,b)=>b.length-a.length).map(name => ({ name: group.name,
    expression: new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegex(name)}(?=$|[^\\p{L}\\p{N}])`, 'giu') })));
export const splitArtists = (rawArtistString: string): string[] => {
  let sanitized = cleanArtistString(rawArtistString);
  if (sanitized === 'Unknown Artist') return ['Unknown Artist'];
  const groups = protectedGroups.map(group => group.name);
  for (const [index, group] of protectedGroups.entries())
    sanitized = sanitized.replace(group.expression, (_, prefix) => `${prefix}DMEXGROUP${index}TOKEN`);
  sanitized = sanitized
    .replace(/[\[(]\s*(?:feat(?:uring)?|ft)(?:\.\s*|\s+)([^\])]+)[\])]/gi, ', $1')
    .replace(/[\[(]\s*(?:singer|vocals?|composer|music director|lyricist)\s*[\])]/gi, ' ');
  const delimiters = /\s*[,，、;&؛+|/\\]\s*|\s+[-–—]\s+|\s+(?:feat(?:uring)?|ft|with|starring|vs)(?:\.\s*|\s+)|\s+and\s+/gi;
  const seen = new Set<string>();
  const parts = sanitized.split(delimiters).map(part => part.replace(/DMEXGROUP(\d+)TOKEN/g, (_, index) => groups[Number(index)])
    .replace(/^["'\s]+|["'\s]+$/g, '').trim()).filter(Boolean)
    .map(canonicalArtistName).filter(name => { const id = artistIdentity(name); if (seen.has(id)) return false; seen.add(id); return true; });
  return parts.length ? parts : ['Unknown Artist'];
};

export type ArtistSort = 'most' | 'fewest' | 'az' | 'za';
export const ARTIST_SORT_OPTIONS = [
  { value: 'most', label: 'Most songs' }, { value: 'fewest', label: 'Fewest songs' },
  { value: 'az', label: 'Name A–Z' }, { value: 'za', label: 'Name Z–A' },
];
export const parseArtistSort = (value: string | null): ArtistSort =>
  ARTIST_SORT_OPTIONS.some(option => option.value === value) ? value as ArtistSort : 'most';
export const sortArtists = (artists: ArtistProfile[], sort: ArtistSort) => [...artists].sort((a,b) =>
  (sort === 'most' ? b.trackIds.length-a.trackIds.length : sort === 'fewest' ? a.trackIds.length-b.trackIds.length : 0)
  || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) * (sort === 'za' ? -1 : 1) || a.id.localeCompare(b.id));
// React replaces artwork dictionaries on changes. Index each immutable snapshot once,
// including missing lookups, instead of scanning every cached portrait for every artist.
const artworkIndices = new WeakMap<Record<string, string>, Map<string, string>>();
export const findArtistArtwork = (images: Record<string,string>, name: string): string | undefined => {
  const direct = images[artistCacheKey(name)];
  if (direct) return direct;
  let index = artworkIndices.get(images);
  if (!index) {
    index = new Map();
    for (const [key, path] of Object.entries(images)) {
      const identity = artistIdentity(key);
      if (!index.has(identity)) index.set(identity, path);
    }
    artworkIndices.set(images, index);
  }
  return index.get(artistIdentity(name));
};

export const buildArtistDictionary = (tracks: { path: string; artist?: string; albumArtist?: string }[]): ArtistProfile[] => {
  const artistMap = new Map<string, ArtistProfile>();
  const paths = new Map<string, Set<string>>();
  for (const track of tracks) {
    for (let name of splitArtists(track.artist || track.albumArtist || 'Unknown Artist')) {
      let id = artistIdentity(name);
      if (!id || id === 'unknown' || id === 'unknownartist') { id = 'unknown-artist'; name = 'Unknown Artist'; }
      if (!artistMap.has(id)) { artistMap.set(id, { id, name, localImagePath: null, trackIds: [] }); paths.set(id,new Set()); }
      if (!paths.get(id)!.has(track.path)) { artistMap.get(id)!.trackIds.push(track.path); paths.get(id)!.add(track.path); }
    }
  }
  return [...artistMap.values()];
};
