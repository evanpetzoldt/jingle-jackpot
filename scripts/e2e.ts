// Browser smoke test: admin starts a round, 3 players join, play, admin ends the round.
// Usage: URL=http://localhost:3000 ADMIN_KEY=changeme OUT=./shots npx tsx scripts/e2e.ts
// WARNING: adds players to the event; reset it afterwards.
import { chromium, type Page } from 'playwright';

const base = process.env.URL ?? 'http://localhost:3000';
const key = process.env.ADMIN_KEY ?? 'changeme';
const OUT = process.env.OUT ?? '.';

const browser = await chromium.launch();
const errors: string[] = [];
const newPage = async () => {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  return p;
};

const admin = await newPage();
admin.on('dialog', (d) => d.accept());
await admin.goto(`${base}/admin`);
await admin.getByLabel('Admin key').fill(key);
await admin.getByRole('button', { name: 'Enter' }).click();
await admin.getByRole('button', { name: /Start round \d/ }).click();

const stamp = Date.now().toString(36).slice(-3);
const players: Page[] = [];
for (const [n, d] of [['Alice', 0], ['Bob', 1], ['Cara', 0]] as const) {
  const p = await newPage();
  await p.goto(base);
  await p.getByPlaceholder('e.g. Jamie R.').fill(`${n} ${stamp}`);
  await p.locator('select').selectOption({ index: d + 1 });
  await p.getByRole('button', { name: 'Join the party' }).click();
  await p.getByText('Table leader?').waitFor();
  players.push(p);
}
await players[0].getByRole('button', { name: 'Start a table' }).click();
const code = (await players[0].locator('.code-display b').textContent())!;
for (const p of players.slice(1)) {
  await p.getByPlaceholder('ABCD').fill(code);
  await p.getByRole('button', { name: 'Join', exact: true }).click();
  await p.locator('.code-display').waitFor();
}
await players[0].getByRole('button', { name: /Deal \(3 players\)/ }).click();

let actions = 0;
for (let i = 0; i < 60; i++) {
  let acted = false;
  for (const p of players) {
    const snow = p.locator('.actions button', { hasText: '❄️' });
    if (await snow.count()) { await snow.first().click(); acted = true; break; }
    const flip = p.getByRole('button', { name: 'Flip a card' });
    if ((await flip.count()) && (await flip.isEnabled())) {
      const bank = p.getByRole('button', { name: /^Bank/ });
      if (i % 3 === 2 && (await bank.isEnabled())) await bank.click();
      else await flip.click();
      acted = true;
      break;
    }
  }
  if (acted) actions++;
  await players[0].waitForTimeout(acted ? 300 : 800);
}
await players[0].screenshot({ path: `${OUT}/table.png` });
console.log('actions', actions);
console.log('log:', await players[0].locator('.log li').allTextContents());

await admin.getByRole('button', { name: /End round now/ }).click();
await players[1].locator('.banner-title', { hasText: 'complete' }).waitFor({ timeout: 60_000 });
await players[1].screenshot({ path: `${OUT}/lobby.png`, fullPage: true });
console.log('banner:', await players[1].locator('.banner').textContent());
console.log('leaderboard rows:', await players[1].locator('.board').first().locator('tbody tr').allTextContents());
await admin.screenshot({ path: `${OUT}/admin.png`, fullPage: true });
const display = await newPage();
await display.goto(`${base}/display`);
await display.waitForTimeout(800);
await display.screenshot({ path: `${OUT}/display.png` });
const join = await newPage();
await join.goto(base);
await join.waitForTimeout(500);
await join.screenshot({ path: `${OUT}/join.png` });
console.log('page errors:', errors);
await browser.close();
