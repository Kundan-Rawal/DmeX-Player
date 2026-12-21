import { load } from '@tauri-apps/plugin-store';
import { invoke } from '@tauri-apps/api/core';
import { createDurableVault } from './durableVault';

const vault = createDurableVault({
  loadLegacy: () => load('library.json', { autoSave: false, defaults: {} }),
  read: key => invoke<string | null>('get_setting', { key: `vault:${key}` }),
  write: (key, value) => invoke('set_setting', { key: `vault:${key}`, value }),
  mirrorError: error => console.warn('Legacy state mirror unavailable; database copy is saved.', error),
});
export const initVault = vault.initialize;
export const vaultSet = vault.set;
export const vaultGet = vault.get;
