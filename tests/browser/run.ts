/** Drives the production build in a real Chrome: sign up → chat → preview → yes → tracking to DELIVERED. Run `npm run build` first. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { startFakeLlm } from './fake-llm';

const PORT = 3890;
const BASE = `http://localhost:${PORT}`;
const SHOTS = path.join('docs', 'screenshots');
const llm = await startFakeLlm();
const app = spawn(process.execPath, [path.join('node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-p', String(PORT)], {
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env, NODE_ENV: 'production', DATABASE_URL: '', ALLOW_LOCAL_DB: '1', PGLITE_DIR: 'memory', APP_URL: BASE, AUTH_SECRET: 'browser-test-secret-browser-test-secret', ORDER_STAGE_SECONDS: '4,6,8,10',
    LLM_PROVIDER: 'openrouter', LLM_MODEL: 'test/scripted', OPENROUTER_API_KEY: 'test', OPENROUTER_BASE_URL: llm.url, LLM_FALLBACK_PROVIDER: '',
  },
});
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome' });
const problems: string[] = [];
let expectedFailure = false;
const pages: Page[] = [];

function watch(page: Page) {
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !expectedFailure) problems.push(`${m.type()}: ${m.text()} (${page.url()})`); });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
}
const noSideScroll = async (page: Page, where: string) => {
  const [scroll, width] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  assert.ok(scroll! <= width!, `${where} scrolls sideways at ${width}px (${scroll}px)`);
};

async function newUser(viewport: { width: number; height: number }, city = 'Bengaluru') {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
  context.setDefaultTimeout(12_000);
  const page = await context.newPage();
  pages.push(page);
  watch(page);
  await page.goto(BASE);
  await noSideScroll(page, 'landing');
  if (viewport.width > 1000) await page.screenshot({ path: path.join(SHOTS, 'landing.png') });
  await page.getByRole('link', { name: 'Start ordering' }).click();
  await page.getByLabel('Email').fill(`b${Date.now()}-${viewport.width}@example.com`);
  await page.getByLabel('Password').fill('correct horse');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Asha');
  await page.getByLabel('City').selectOption(city);
  await page.getByLabel('Delivery address').fill('12 Church Street');
  await page.getByRole('radio', { name: /^Vegetarian/ }).check();
  await page.getByRole('checkbox', { name: 'Peanuts' }).check();
  await noSideScroll(page, 'onboarding');
  await page.getByRole('button', { name: 'Save and start' }).click();
  await page.getByText('What do you feel like eating?').waitFor();
  return { context, page };
}

async function desktop() {
  const { context, page } = await newUser({ width: 1280, height: 800 });
  await page.screenshot({ path: path.join(SHOTS, 'chat-empty.png') });
  const box = page.getByLabel('Message to Genie');
  // Keyboard only: type and press Enter.
  await box.fill('something spicy under 300 in 30 minutes');
  await box.press('Enter');
  await page.getByText('Shall I place it?').waitFor();
  await page.getByText(/Searched for spicy dishes under ₹300 in 30 min · 4 dishes found/).waitFor();
  await page.getByRole('region', { name: 'Order preview' }).getByText('12 Church Street, Bengaluru').waitFor();
  await page.getByRole('complementary', { name: 'Cart' }).getByText('Total').waitFor();
  await page.screenshot({ path: path.join(SHOTS, 'chat-preview.png') });
  await page.getByRole('button', { name: 'Yes, place order' }).click();
  await page.getByText('Your order is placed.').waitFor();
  await page.getByText('Being prepared').waitFor({ timeout: 15_000 });
  await page.screenshot({ path: path.join(SHOTS, 'tracking.png') });
  await page.getByRole('status').getByText('Delivered').waitFor({ timeout: 20_000 });

  // The chat survives a reload from the database.
  await page.reload();
  await page.getByText('Your order is placed.').waitFor();
  await page.getByText('Past preview').waitFor();

  // A failing model shows a message and a way to retry.
  expectedFailure = true;
  await box.fill('break');
  await box.press('Enter');
  await page.getByRole('button', { name: 'Try again' }).waitFor();
  expectedFailure = false;

  await page.getByRole('button', { name: 'New chat' }).click();
  await page.getByRole('button', { name: 'My usual, please' }).waitFor({ state: 'detached' }).catch(() => undefined);
  await box.fill('ten of something spicy');
  await box.press('Enter');
  await page.getByRole('button', { name: 'Yes, place order' }).click();
  await page.getByRole('button', { name: /Yes, really order for/ }).click();
  await page.getByText('Your order is placed.').waitFor();

  // Starting a new chat while Genie is answering really starts one, and does not carry on in the old one.
  const chatId = () => new URL(page.url()).searchParams.get('c');
  const old = chatId();
  assert.ok(old);
  await box.fill('one more spicy dish');
  await box.press('Enter');
  await page.getByRole('button', { name: 'Stop Genie' }).waitFor();
  await page.getByRole('button', { name: 'New chat' }).click();
  await page.getByText('What do you feel like eating?').waitFor();
  assert.equal(chatId(), null);
  await box.fill('something spicy');
  await box.press('Enter');
  await page.getByText('Shall I place it?').waitFor();
  await page.waitForURL((url) => url.searchParams.has('c'));
  assert.notEqual(chatId(), old);

  await page.getByRole('link', { name: 'Orders' }).click();
  await page.getByRole('heading', { name: 'Orders' }).waitFor();
  assert.ok(await page.getByText(/^1 × /).count() >= 1);
  await page.getByRole('link', { name: 'Connect' }).click();
  await page.getByLabel('Name it after the assistant').fill('Claude Code');
  await page.getByRole('button', { name: 'Create token' }).click();
  await page.getByText('Copy it now.').waitFor();
  assert.match(await page.getByLabel('Claude Code setup').innerText(), /claude mcp add --transport http twiggy .*Bearer twg_/);
  await page.getByRole('button', { name: 'Revoke Claude Code' }).click();
  await page.getByRole('button', { name: 'Revoke Claude Code' }).waitFor({ state: 'detached' });
  await page.getByRole('link', { name: 'Profile' }).click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Saved', { exact: true }).waitFor();
  await context.close();
}

async function mobile() {
  const { context, page } = await newUser({ width: 360, height: 740 });
  await noSideScroll(page, 'chat');
  await page.getByLabel('Message to Genie').fill('something spicy');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByText('Shall I place it?').waitFor();
  await noSideScroll(page, 'chat with preview');
  await page.screenshot({ path: path.join(SHOTS, 'mobile-chat.png') });
  await page.getByRole('button', { name: /Open cart, 1 items/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Cart' });
  await sheet.getByRole('button', { name: /^One more/ }).click();
  await sheet.getByText('2', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(SHOTS, 'mobile-cart.png') });

  await sheet.getByRole('button', { name: 'Order with friends' }).click();
  const link = await sheet.getByLabel('Group order link').inputValue();
  const friend = await (await browser.newContext({ viewport: { width: 360, height: 740 } })).newPage();
  watch(friend);
  await friend.goto(link);
  await noSideScroll(friend, 'group page');
  await friend.getByLabel('Your name').fill('Ravi');
  await friend.getByRole('button', { name: /^Add / }).last().click();
  await friend.getByText(/^Added /).first().waitFor();
  await friend.screenshot({ path: path.join(SHOTS, 'group.png') });
  // The open cart follows by itself. Nobody refreshes it.
  await sheet.getByText('Added by Ravi').waitFor({ timeout: 10_000 });
  await friend.context().close();
  await sheet.getByRole('button', { name: 'Close cart' }).click();
  // The friend's dish changed the cart, so the old preview must not be orderable.
  await page.getByLabel('Message to Genie').fill('yes');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByText('Shall I place it?').nth(1).waitFor();
  assert.equal(await page.getByText('Your order is placed.').count(), 0);
  for (const name of ['Orders', 'Connect', 'Profile']) {
    await page.getByRole('link', { name }).click();
    await page.getByRole('heading', { level: 1 }).waitFor();
    await page.waitForURL(`**/${name.toLowerCase()}`);
    await noSideScroll(page, name);
  }
  await context.close();
}

let failed = false;
try {
  const deadline = Date.now() + 60_000;
  while (!(await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false))) {
    if (app.exitCode !== null || Date.now() > deadline) throw new Error('The app did not start.');
    await new Promise((r) => setTimeout(r, 300));
  }
  const results = await Promise.allSettled([desktop(), mobile()]);
  for (const r of results) if (r.status === 'rejected') { failed = true; console.error(r.reason); }
  if (failed) await Promise.all(pages.filter((p) => !p.isClosed()).map((p, i) => p.screenshot({ path: path.join('.data', `browser-failure-${i}.png`) })));
  if (problems.length) { failed = true; console.error(`Console problems:\n${problems.join('\n')}`); }
  if (!failed) console.log('Browser flow passed on desktop and at 360 px, with no console errors.');
} finally {
  await browser.close();
  app.kill();
  llm.server.close();
}
process.exit(failed ? 1 : 0);
