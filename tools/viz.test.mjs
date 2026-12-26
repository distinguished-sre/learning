// Проверки визуализаций в настоящем браузере по собранному сайту: каждый виджет каждого урока
// рисуется без ошибок на компьютере и телефоне, шаблоны из каталога отвечают на действия.
// Запуск: npm install --no-save playwright && npx playwright install chromium
//         SITE_DIR=_site node --test tools/viz.test.mjs  (из корня; PAGES=кусок-пути берёт часть страниц)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.resolve(ROOT, process.env.SITE_DIR || '_site');
const BASE = '/learning';
const DEMO = `${BASE}/load-tester/viz-demo.html`;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

let chromium = null;
try { ({ chromium } = await import('playwright')); } catch (e) {}
const skip = !chromium ? 'нет playwright' : !existsSync(SITE) ? 'нет собранного сайта ' + SITE : false;
if (skip && process.env.CI) throw new Error(skip);

let server, origin, browser;
before(async () => {
  if (skip) return;
  server = createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const f = path.join(SITE, p.slice(BASE.length));
    if (!p.startsWith(BASE + '/') || !f.startsWith(SITE) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
    res.end(readFileSync(f));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch();
});
after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

function pages() {
  const out = [];
  (function walk(dir) {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p);
      else if (f.name.endsWith('.html') && readFileSync(p, 'utf8').includes('data-viz=')) out.push(BASE + '/' + path.relative(SITE, p).split(path.sep).join('/'));
    }
  })(SITE);
  return out.filter(p => p.includes(process.env.PAGES || '')).sort();
}

for (const [name, width] of [['компьютер', 1280], ['телефон', 390]]) {
  test(`все виджеты рисуются: ${name}`, { skip, timeout: 240000 }, async () => {
    const todo = pages(), bad = [];
    assert.ok(todo.length, 'страниц с виджетами нет');
    // mermaid и картинки виджетам не нужны, без них страницы открываются быстрее
    await Promise.all(Array.from({ length: 5 }, async () => {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
      await ctx.route(/mermaid|\.png/, r => r.abort());
      for (let url; (url = todo.shift());) {
        const page = await ctx.newPage(), errors = [];
        page.on('pageerror', e => errors.push('JS: ' + e.message));
        await page.goto(origin + url, { waitUntil: 'load' });
        await page.waitForTimeout(150);
        const check = () => page.evaluate(() => {
          const out = [], doc = document.documentElement;
          if (doc.scrollWidth > doc.clientWidth + 1) out.push('страница шире экрана на ' + (doc.scrollWidth - doc.clientWidth));
          document.querySelectorAll('.viz[data-viz]').forEach((v, i) => {
            const id = v.dataset.viz + ' №' + (i + 1), err = v.querySelector('.viz-error');
            if (err) out.push(id + ': ' + err.textContent);
            else if (!v.children.length || v.clientHeight < 60) out.push(id + ': пусто');
            if (/NaN|undefined|Infinity/.test(v.querySelector('.viz-stage')?.innerHTML || '')) out.push(id + ': NaN или undefined в разметке');
            if (v.scrollWidth > v.clientWidth + 1) out.push(id + ': содержимое шире блока');
          });
          return out;
        });
        let found = await check();
        // на занятой машине раскладка могла не успеть: смотрим ещё раз
        if (found.length) { await page.waitForTimeout(800); found = await check(); }
        errors.push(...found);
        if (errors.length) bad.push(url + '\n    ' + errors.join('\n    '));
        await page.close();
      }
      await ctx.close();
    }));
    assert.equal(bad.length, 0, '\n' + bad.join('\n'));
  });
}

async function demo(fn, options = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', ...options });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(origin + DEMO, { waitUntil: 'load' });
  const first = name => page.locator(`[data-viz="${name}"]`).first();
  try { await fn(page, first); } finally { await ctx.close(); }
  assert.deepEqual(errors, []);
}

test('график: подсказка, скрытие ряда, масштаб выделением и возврат', { skip }, () => demo(async (page, first) => {
  const w = first('ui-panel'), svg = w.locator('.ui-svg');
  await svg.scrollIntoViewIfNeeded(); const b = await svg.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + 80);
  assert.match(await w.locator('.viz-tip').innerText(), /p95/);
  const lines = await svg.locator('.ln').count();
  await svg.locator('.end').first().click();
  assert.equal(await svg.locator('.ln').count(), lines - 1);
  await w.locator('.ui-legend button[aria-pressed=false]').click();
  assert.equal(await svg.locator('.ln').count(), lines);
  await page.mouse.move(b.x + b.width * .4, b.y + 80); await page.mouse.down(); await page.mouse.move(b.x + b.width * .7, b.y + 80, { steps: 5 }); await page.mouse.up();
  const reset = w.locator('.ui-reset'); assert.ok(await reset.isVisible()); await reset.click(); assert.ok(!await reset.isVisible());
}));

test('логи: раскрытие строки, фильтр по полю, вид Loki', { skip }, () => demo(async (page, first) => {
  const w = first('ui-logs'), rows = w.locator('.ui-docwrap:not(.off)'), all = await rows.count();
  await w.locator('.ui-doc[role=button]').first().click();
  await w.locator('.ui-kv tr', { hasText: 'level' }).first().locator('button').first().click();
  assert.equal(await w.locator('.ui-pill').count(), 1); assert.ok(await rows.count() < all);
  await w.locator('.ui-pill button').click(); assert.equal(await rows.count(), all);
  await w.locator('.ui-switch button', { hasText: 'Loki' }).click();
  assert.equal(await w.locator('.ui-app').innerText(), 'Grafana'); assert.equal(await w.locator('.ui-loki').count(), all);
}));

test('LogQL переводится в KQL', { skip }, () => demo(async page => {
  const kql = await page.evaluate(() => ['{service="shop"} | json | route="/api/orders" | duration_ms > 1000', '{app=~"a|b", level!="INFO"} |= "x y" != "z"', '{a="b"} | json | status=~"5.."| line_format `{{.a}}`', '{route="/x/{id}"} |~ "(?i)timeout" | level="error" or level="warn"'].map(q => window.LTUI.toKql(q)));
  assert.deepEqual(kql, ['service : "shop" and route : "/api/orders" and duration_ms > 1000', 'app : ("a" or "b") and not level : "INFO" and "x y" and not "z"', 'a : "b" and (status >= 500 and status < 600)', 'route : "/x/{id}" and message : "timeout" and (level : "error" or level : "warn")']);
}));

test('трейс сворачивается, терминал допечатывается, задача CI открывает шаги', { skip }, () => demo(async (page, first) => {
  const t = first('ui-trace'), spans = t.locator('.ui-spanbox:not(.off)'), n = await spans.count();
  await t.locator('button.tw').first().click(); assert.equal(await spans.count(), 1);
  await t.locator('button.tw').first().click(); assert.equal(await spans.count(), n);
  assert.equal(await first('ui-terminal').locator('.off').count(), 0);
  const p = first('ui-pipeline'); await p.locator('.ui-jobcard', { hasText: 'scan' }).click();
  assert.match(await p.locator('.ui-job').innerText(), /trivy image/);
}));

test('с анимацией всё доходит до конца', { skip }, () => demo(async (page, first) => {
  const w = first('ui-terminal'); await w.scrollIntoViewIfNeeded();
  assert.equal(await w.locator('.off').count(), 0, 'до нажатия виден готовый вывод');
  await w.getByRole('button', { name: /Показать в движении/ }).click(); assert.ok(await w.locator('.off').count() > 0);
  await w.getByRole('button', { name: /Показать ещё раз/ }).waitFor({ timeout: 15000 });
  assert.equal(await w.locator('.off').count(), 0);
  const s = first('ui-stat'); await s.scrollIntoViewIfNeeded(); await page.waitForTimeout(1300);
  assert.equal(await s.locator('.ui-stat-v span').first().innerText(), '7');
}, { reducedMotion: 'no-preference' }));

test('сразу видна готовая картинка, само ничего не стирается', { skip }, () => demo(async page => {
  // пустая сетка или рисунок, который начинается заново, выглядят как поломка
  const look = () => page.evaluate(() => [...document.querySelectorAll('.viz')].map((v, i) => ({ id: v.dataset.viz + ' №' + i, html: [...v.querySelectorAll('.viz-svg')].map(s => s.innerHTML).join(''),
    empty: [...v.querySelectorAll('.viz-svg')].some(s => !s.querySelector('.stroke, .fill, circle, [class*="c-"], path:not(.axis):not(.area), polyline')) })));
  const a = await look(); assert.deepEqual(a.filter(x => x.empty).map(x => x.id), []);
  await page.waitForTimeout(2500); const b = await look();
  assert.deepEqual(b.filter((x, i) => x.html !== a[i].html).map(x => x.id), []);
}, { reducedMotion: 'no-preference' }));

test('показ доходит до конца сам, ползунок на паузе рисует итог', { skip }, () => demo(async (page, first) => {
  const w = first('k6-vu-lanes'), btn = w.locator('.viz-buttons button').first(), bars = () => w.locator('.viz-svg .response.fill').count(), all = await bars();
  await btn.click(); await page.waitForTimeout(300); await btn.click(); assert.match(await btn.innerText(), /Продолжить/);
  await w.locator('input[type=range]').nth(1).evaluate(x => x.dispatchEvent(new Event('input', { bubbles: true })));
  assert.equal(await bars(), all); assert.match(await btn.innerText(), /ещё раз/);
  await btn.click(); await w.getByRole('button', { name: /Показать ещё раз/ }).waitFor({ timeout: 20000 }); assert.equal(await bars(), all);
}, { reducedMotion: 'no-preference' }));

test('ровная линия у оси подписана числом, up рисуется ступенькой', { skip }, () => demo(async page => {
  const r = await page.evaluate(() => {
    const el = document.createElement('div'); el.style.width = '700px'; document.body.append(el); const x = ['0', '1', '2', '3', '4', '5'], tip = { show() {}, hide() {} };
    LTUI.timeseries(el, { title: 'a', xs: x, max: 5000, unit: 'ms', reveal: false, series: [{ name: 'p95', color: 'green', values: [44, 45, 44, 46, 44, 45] }] }, tip); const flat = el.querySelector('.flat')?.textContent; el.replaceChildren();
    LTUI.timeseries(el, { title: 'up', xs: x, onoff: true, reveal: false, series: [{ name: 'up', color: 'green', values: [1, 1, 0, 0, 1, 1] }] }, tip); return { flat, d: el.querySelector('path.ln').getAttribute('d'), text: el.textContent };
  });
  assert.match(r.flat, /≈ 45\sms/); assert.doesNotMatch(r.d, /C/); assert.match(r.text, /1 работает/);
}));

test('адреса скриптов и стилей с версией: старый файл из кэша не смешается с новой страницей', { skip }, () => demo(async page => {
  const bare = await page.evaluate(() => [...document.querySelectorAll('script[src], link[rel=stylesheet]')].map(e => e.src || e.href).filter(u => /\/assets\//.test(u) && !/\?v=\d+/.test(u)));
  assert.deepEqual(bare, []);
}));

test('на печати всё в конечном виде, даже если страницу не листали', { skip }, () => demo(async page => {
  await page.evaluate(() => dispatchEvent(new Event('beforeprint')));
  const bad = await page.evaluate(() => {
    const out = [], all = s => [...document.querySelectorAll(s)];
    if (all('.ui.is-wait, .ui .is-wait').length) out.push('блоки ждут показа');
    if (all('.ui-term .off').length) out.push('терминал не допечатан');
    if (all('.ui-jobcard .ui-st').some(e => ['waiting', 'running'].includes(e.dataset.s))) out.push('задачи CI не закончены');
    if (all('.ui-svg clipPath rect').some(e => !(+e.getAttribute('width') > 20))) out.push('линии не дорисованы');
    if (document.querySelector('[data-viz="ui-stat"] .ui-stat-v span').textContent !== '7') out.push('числа не досчитаны');
    return out;
  });
  assert.deepEqual(bad, []);
  await page.emulateMedia({ media: 'print' });
  const color = await page.evaluate(() => [...document.querySelectorAll('.ui')].map(e => getComputedStyle(e).getPropertyValue('--u-panel').trim()));
  assert.ok(color.every(c => /^#fff$/i.test(c)), 'на бумаге фон светлый: ' + color);
}, { reducedMotion: 'no-preference' }));

test('таблица: пустые в конце, итог внизу; фокус после фильтра; граф сужается', { skip }, () => demo(async (page, first) => {
  const l = first('ui-locust'), col = l.locator('th button', { hasText: '# Requests' }), names = () => l.locator('tbody tr').last().innerText();
  await col.click(); assert.match(await names(), /Aggregated/); await col.click(); assert.match(await names(), /Aggregated/);
  const order = await page.evaluate(() => {
    const el = document.createElement('div'); document.body.append(el); window.LTUI.table(el, ['a'], [[9], [null], [10], ['']]);
    const b = el.querySelector('th button'), read = () => [...el.querySelectorAll('td')].map(t => t.textContent).join(); b.click(); const down = read(); b.click(); const up = read(); el.remove(); return [down, up];
  });
  assert.deepEqual(order, ['10,9,,', '9,10,,']);
  const w = first('ui-logs'); await w.locator('.ui-field', { hasText: 'level' }).focus(); await page.keyboard.press('Enter'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
  assert.equal(await w.locator('.ui-pill').count(), 1); assert.equal(await page.evaluate(() => document.activeElement.dataset.k), 'level');
  const p = first('ui-pipeline'), over = () => p.locator('.ui-graph').evaluate(e => e.scrollWidth - e.clientWidth);
  await page.setViewportSize({ width: 900, height: 900 }); await page.waitForTimeout(200); assert.ok(await over() <= 1, 'лишняя прокрутка графа ' + await over());
}));

test('подсветка пары «поле: значение» видна и в Kibana', { skip }, () => demo(async page => {
  await page.goto(origin + BASE + '/monitoring/01-basics/01-signals.html', { waitUntil: 'load' });
  assert.ok(await page.locator('[data-viz="ui-logs"] mark').count() > 0);
}));

test('жизнь алерта: текст совпадает с полосой состояний', { skip }, () => demo(async page => {
  const w = page.locator('[data-viz="obs-alert-life"]').first(), text = () => w.evaluate(e => e.querySelector('.viz-verdict').textContent + ' ' + e.querySelector('.viz-explain').textContent);
  const set = (n, v) => w.locator('input[type=range]').nth(n).evaluate((e, v) => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }, v);
  await set(0, 5); await set(1, 120); await w.getByRole('button', { name: /Провал метрики/ }).click();
  assert.match(await text(), /загорелся в 7:50/); assert.match(await text(), /уведомление не ушло/);
  await set(0, 1); await set(1, 0); assert.doesNotMatch(await text(), /погас, никого не разбудив/);
}));

test('касание: подсказка остаётся, легенда не гасит соседние ряды', { skip }, () => demo(async (page, first) => {
  const w = first('ui-panel'), svg = w.locator('.ui-svg'); await svg.scrollIntoViewIfNeeded();
  await svg.tap({ position: { x: 150, y: 80 } }); assert.ok(await w.locator('.viz-tip').isVisible());
  const b = w.locator('.ui-legend button').first(); await b.tap(); await b.tap(); assert.equal(await svg.locator('.dim').count(), 0);
  assert.ok(!await w.locator('.viz-tip').isVisible());
}, { viewport: { width: 390, height: 844 }, hasTouch: true }));
