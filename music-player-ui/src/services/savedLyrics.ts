import { readTextFile } from '@tauri-apps/plugin-fs';
import { Track } from '../types';
import { parseLRC } from '../utils/formatters';
import { vaultGet, vaultSet } from './vault';

const key = (track: Track) => `lrc_${track.source === 'cloud' && track.sourceId ? `cloud:${track.sourceId}` : track.path}`;
export async function readSavedLyrics(track: Track): Promise<string | null> {
  const primary = key(track), legacy = `lrc_${track.path}`;
  let text = await vaultGet<string>(primary);
  if (!text && primary !== legacy) {
    text = await vaultGet<string>(legacy);
    if (text) await vaultSet(primary, text);
  }
  if (text && parseLRC(text).length) return text;
  if (!track.path.startsWith('content://') && !/^https?:/.test(track.path)) {
    const dot = track.path.lastIndexOf('.');
    if (dot > track.path.lastIndexOf('/') && dot > track.path.lastIndexOf('\\')) {
      const sidecar = await readTextFile(track.path.slice(0, dot) + '.lrc').catch(() => null);
      if (sidecar && parseLRC(sidecar).length) { await vaultSet(primary, sidecar); return sidecar; }
    }
  }
  return null;
}
export async function saveLyrics(track: Track, text: string) {
  const parsed = parseLRC(text);
  if (!parsed.length) throw new Error('No valid synced lyrics received');
  await vaultSet(key(track), text);
  return parsed;
}
