import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE || 'C:/Users/LEGION/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs').href);
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
 const page=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
 await page.goto((process.env.PLAYER_TEST_URL || 'http://127.0.0.1:1420')+'/tests/player-visualizers.html?player&title='+encodeURIComponent('Wonderful music from the distant stars'));
 await page.waitForSelector('.mep-title-wrap .rfm-marquee-container');
 await page.setViewportSize({width:915,height:412});
 await page.waitForFunction(()=>!document.querySelector('.mep-title-wrap .rfm-marquee-container'));
 assert.equal(await page.locator('.mep-title').textContent(),'Wonderful music from the distant stars');
 await page.setViewportSize({width:360,height:800});
 await page.waitForSelector('.mep-title-wrap .rfm-marquee-container');
 console.log('PASS: title scrolls only when its measured width exceeds available space, including rotation');
} finally {await browser.close();}
