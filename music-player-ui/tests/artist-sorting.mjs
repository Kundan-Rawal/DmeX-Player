import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE || 'C:/Users/LEGION/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs').href);
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
 for(const viewport of [{width:390,height:844},{width:800,height:360}]) {
  const context=await browser.newContext({viewport,isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36'});
  const page=await context.newPage();
  await page.goto((process.env.PLAYER_TEST_URL || 'http://127.0.0.1:1420')+'/tests/mobile-redesign.html?mobile&artist-grouping');
  await page.getByRole('button',{name:'Artists',exact:true}).click();
  const rows=page.locator('.dmex-mobile-route-page[data-current=true] .dmex-mobile-artist-row');
  await rows.first().waitFor();
  assert.equal(await rows.count(),3,'All Rahman spellings merge into one artist');
  assert.match(await rows.first().innerText(),/A\. R\. Rahman[\s\S]*50 tracks/);
  const choose=async(label)=>{await page.getByRole('combobox',{name:'Sort artists',exact:true}).click();await page.getByRole('option',{name:label,exact:true}).click();};
  await choose('Fewest songs');assert.match(await rows.first().innerText(),/Shreya Ghoshal[\s\S]*10 tracks/);
  await choose('Name Z–A');assert.match(await rows.first().innerText(),/Sonu Nigam/);
  await page.reload();await page.getByRole('button',{name:'Artists',exact:true}).click();await rows.first().waitFor();assert.match(await rows.first().innerText(),/Sonu Nigam/,'Sort survives restart');
  await choose('Most songs');await rows.first().click();
  await page.getByRole('heading',{name:'A. R. Rahman',exact:true}).waitFor();
  assert.match(await page.locator('.dmex-mobile-route-page[data-current=true] .dmex-mobile-collection-summary').innerText(),/50 tracks/,'Artist route includes every matching spelling');
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await page.getByRole('button',{name:'Search library',exact:true}).click();
  await page.getByRole('textbox',{name:'Search library'}).fill('AR Rahman');
  await page.locator('.dmex-mobile-route-page[data-current=true] .dmex-mobile-search-entities').getByRole('button',{name:'A. R. Rahman',exact:true}).waitFor();
  console.log(`PASS ${viewport.width}: merged artist counts, four sort options, saved sorting, artist tracks, punctuation-independent artist search`);
  await context.close();
 }
}finally{await browser.close();}
