// Headless dev harness: loads dev.html, runs a render, saves canvases as PNGs.
const { chromium } = require('playwright');
(async () => {
  const opts = JSON.parse(process.argv[2] || '{}');
  const out = process.argv[3] || '/tmp/dev';
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('[console]', m.type(), m.text()); });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto('http://127.0.0.1:8123/dev.html');
  await page.waitForFunction(() => window.runTest);
  const res = await page.evaluate((o) => window.runTest(o).catch((e) => ({ error: String(e.stack || e) })), opts);
  console.log(JSON.stringify(res));
  for (const id of ['final', 'optical', 'raw', 'scene']) {
    const data = await page.evaluate((i) => document.getElementById(i).toDataURL('image/png'), id);
    require('fs').writeFileSync(`${out}-${id}.png`, Buffer.from(data.split(',')[1], 'base64'));
  }
  await browser.close();
})();
