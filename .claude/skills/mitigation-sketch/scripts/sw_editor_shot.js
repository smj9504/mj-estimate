// Screenshot each floor of a job's Sketch tab in SimpleWorks.
// node sw_editor_shot.js <out_prefix> <job_id>   (the agent proxy injects the real token; the stored one is a dummy)
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ proxy: { server: process.env.HTTPS_PROXY } });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await ctx.addInitScript(() => {
    localStorage.setItem('auth_token', 'proxy-injected');
    localStorage.setItem('auth_user', JSON.stringify({ id: 'x', username: 'viewer', role: 'admin' }));
  });
  const page = await ctx.newPage();
  await page.goto('https://simple-works.vercel.app/water-mitigation/' + process.argv[3], { waitUntil: 'networkidle', timeout: 90000 });
  try {
    await page.getByText(/^Photos \(\d+\)$/).first().waitFor({ timeout: 120000 });
    await page.getByText('Sketch', { exact: true }).last().click();
    await page.getByText('1st Floor', { exact: true }).first().waitFor({ timeout: 90000 });
  } catch (e) { await page.screenshot({ path: process.argv[2] + '_fail.png' }); throw e; }
  await page.waitForTimeout(8000);
  await page.screenshot({ path: process.argv[2] + '_1.png' });
  for (const [i, lbl] of [[2, '1st Floor'], [3, '2nd Floor'], [4, 'Basement']]) {
    const t = page.getByText(lbl, { exact: true }).first();
    if (await t.count()) { await t.click(); await page.waitForTimeout(5000); await page.screenshot({ path: process.argv[2] + `_${i}.png` }); }
  }
  await browser.close();
})().catch(e => { console.error(e.message); process.exit(1); });
