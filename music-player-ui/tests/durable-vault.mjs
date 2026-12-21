import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const code=ts.transpileModule(await readFile(new URL('../src/services/durableVault.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {createDurableVault}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const db=new Map(), legacyValues=new Map([['lyrics','[00:01]saved'],['zero',0],['off',false]]);
let loads=0, fail=false, mirrorFail=false;
const backend={
 loadLegacy:async()=>{loads++;await delay(5);return {get:async k=>legacyValues.get(k),set:async(k,v)=>legacyValues.set(k,v),save:async()=>{if(mirrorFail)throw Error('mirror failure');}};},
 read:async k=>db.get(k)??null,
 write:async(k,v)=>{await delay(k==='settings'?3:0);if(fail)throw Error('disk unavailable');db.set(k,v);},
};
let vault=createDurableVault(backend);
assert.deepEqual(await Promise.all([vault.get('lyrics'),vault.get('zero'),vault.get('off')]),['[00:01]saved',0,false]);
assert.equal(loads,1,'Concurrent reads share one legacy store');
assert.equal(db.get('lyrics'),JSON.stringify('[00:01]saved'),'Old lyrics migrate to database');
await Promise.all([vault.set('settings',{volume:1}),vault.set('lyrics','[00:02]new'),vault.set('settings',{volume:0})]);
assert.deepEqual(JSON.parse(db.get('settings')),{volume:0},'Last queued state wins');
mirrorFail=true;
await vault.set('lyrics','[00:03]durable');
vault=createDurableVault({...backend,loadLegacy:async()=>{throw Error('legacy missing');}});
assert.equal(await vault.get('lyrics'),'[00:03]durable','Restart reads database even when legacy file is unavailable');
fail=true; await assert.rejects(vault.set('lyrics','[00:04]not saved'),/disk unavailable/);
fail=false; assert.equal(await vault.get('lyrics'),'[00:03]durable','Failed save keeps prior durable lyrics');
await vault.set('settings',{shuffle:false,repeat:'OFF'});
assert.deepEqual(await vault.get('settings'),{shuffle:false,repeat:'OFF'},'A failed write does not poison later reads/writes');
await assert.rejects(vault.set('undefined',undefined),/undefined/);
console.log('PASS: legacy migration, shared initialization, serialized writes, false/zero state, restart recovery, failed writes and recovery');
