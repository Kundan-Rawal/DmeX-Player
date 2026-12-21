import { mockIPC } from '@tauri-apps/api/mocks';
import { readSavedLyrics, saveLyrics } from '../src/services/savedLyrics';
let fail = false;
mockIPC((command, payload) => {
  if (command === 'get_setting') return localStorage.getItem('test-db:' + payload?.key);
  if (command === 'set_setting') { if (fail) throw new Error('Disk unavailable'); localStorage.setItem('test-db:' + payload?.key, payload?.value as string); return; }
  if (command === 'plugin:store|load') return 1;
  if (command === 'plugin:store|get') return [null, false];
  throw new Error('Legacy writes and sidecar are unavailable in this test');
});
(window as any).persistence = { read: readSavedLyrics, save: saveLyrics, fail: (value: boolean) => { fail = value; } };


