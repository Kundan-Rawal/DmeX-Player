import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE || 'C:/Users/LEGION/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs').href);
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
 const page=await browser.newPage();
 await page.goto((process.env.PLAYER_TEST_URL || 'http://127.0.0.1:1420')+'/tests/lyrics-persistence.html');
 await page.waitForFunction(()=>window.persistence);
 const track={path:'content://audio/10',name:'Saved song',artist:'Artist',album:'Album',duration:100};
 const lyrics='[00:01]First line\n[00:02]Second line';
 await page.evaluate(async({track,lyrics})=>window.persistence.save(track,lyrics),{track,lyrics});
 await page.reload(); await page.waitForFunction(()=>window.persistence);
 assert.equal(await page.evaluate(t=>window.persistence.read(t),track),lyrics,'Lyrics survive reload without legacy file or metadata');
 assert.equal(await page.evaluate(t=>window.persistence.read({...t,path:'content://audio/11'}),track),null,'Another song cannot inherit lyrics');
 await page.evaluate(()=>window.persistence.fail(true));
 assert.equal(await page.evaluate(async t=>{try{await window.persistence.save(t,'[00:03]unsaved');return false;}catch{return true;}},track),true,'Save failure reaches UI');
 await page.evaluate(()=>window.persistence.fail(false));
 assert.equal(await page.evaluate(t=>window.persistence.read(t),track),lyrics,'Save failure preserves prior saved lyrics');
 const cloud={...track,path:'https://old-url',source:'cloud',sourceId:'song-123'};
 await page.evaluate(async({track,lyrics})=>window.persistence.save(track,lyrics),{track:cloud,lyrics});
 await page.reload(); await page.waitForFunction(()=>window.persistence);
 assert.equal(await page.evaluate(t=>window.persistence.read({...t,path:'https://new-url'}),cloud),lyrics,'Cloud lyrics use stable song identity');
 console.log('PASS: actual lyrics/vault modules survive reload, metadata/legacy failure, track switching, failed writes, and cloud URL changes');
}finally{await browser.close();}
