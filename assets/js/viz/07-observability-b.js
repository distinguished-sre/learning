/* Виджеты второй половины темы 7 «Метрики, логи и алерты» (уроки 7.4-7.6): регистрируются через window.LTViz.
   Префикс obs-. Модели упрощены для объяснения, числа не измерения учебного стенда.

   obs-use-board: метод USE на ресурсах стенда: загрузка, насыщение, ошибки в разных поломках.
     data-scenario  idle | bcrypt | leak | payment | index (по умолчанию bcrypt)
   obs-log-query: поток JSON-логов «Магазина» и сборка запроса LogQL из фильтров.
     data-preset    all | errors (по умолчанию all)
   obs-alert-life: жизненный цикл алерта inactive, pending, firing по графику доли ошибок.
     data-threshold порог, % (по умолчанию 5)
     data-for       выдержка for, секунд (по умолчанию 120) */
(function () {
  'use strict';
  var L = window.LTViz;
  if (!L) return;
  var html = L.html, esc = L.esc, num = L.num, fmt = L.fmt, lerp = L.lerp;

  if (!document.getElementById('obsb-style')) {
    var st = document.createElement('style');
    st.id = 'obsb-style';
    st.textContent = [
      '.obsb-tabs{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;margin:0 0 8px}',
      '.obsb-tabs b{flex:none;font-size:.8rem;color:var(--muted);min-width:5.5em}',
      '.obsb-tabs button{min-height:32px;padding:3px 10px;font-size:.85rem}',
      '.obsb-f{display:flex;flex-wrap:wrap;align-items:center;gap:6px 18px;padding:2px 14px 8px}',
      '.obsb-f>span{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12px;color:var(--u-muted)}',
      '.obsb-logs .ui-query{margin:0 14px 6px;align-items:baseline}.obsb-logs .ui-search .ui-query{margin:0}',
      '.obsb-logs .ui-query code,.obsb-logs .ui-kql code{min-width:0;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.obsb-logs .ui-hist i.c-gray{opacity:.35}',
      '.obsb-logs .ui-docs{min-height:12em}.obsb-logs .ui-loki{cursor:default}',
      '.obsb-logs .ui-doc{grid-template-columns:40px minmax(0,1fr);cursor:default}.obsb-logs .ui-doc .doc{grid-column:2}'
    ].join('\n');
    document.head.appendChild(st);
  }

  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0; var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function mmss(t) { t = Math.round(t); var s = t % 60; return Math.floor(t / 60) + ':' + (s < 10 ? '0' : '') + s; }
  // Ряд кнопок-переключателей: один выбранный вариант в группе.
  function tabs(parent, title, options, current, fn) {
    var row = html('div', undefined, 'obsb-tabs'), btns = [];
    row.appendChild(html('b', title));
    options.forEach(function (o) {
      var b = html('button', o[1]); b.type = 'button';
      b.setAttribute('aria-pressed', String(o[0] === current));
      b.addEventListener('click', function () {
        btns.forEach(function (x) { x.setAttribute('aria-pressed', 'false'); });
        b.setAttribute('aria-pressed', 'true'); fn(o[0]);
      });
      btns.push(b); row.appendChild(b);
    });
    parent.appendChild(row);
    return { set: function (val) { options.forEach(function (o, i) { btns[i].setAttribute('aria-pressed', String(o[0] === val)); }); } };
  }

  /* ---------- obs-use-board ---------- */
  var RES = [
    { n: 'CPU хоста', u: 'node_cpu_seconds_total{mode="idle"}', uq: '1 - avg(rate(node_cpu_seconds_total{mode="idle"}[1m]))', sq: 'node_load1 / count without (cpu, mode) (node_cpu_seconds_total{mode="idle"})', eq: null,
      sName: 'очередь', sUnit: 'загрузка на ядро', sf: function (s) { return fmt(s, 1); }, sBad: function (s) { return s >= 1 ? 2 : s >= 0.7 ? 1 : 0; } },
    { n: 'CPU контейнера shop (лимит 1 ядро)', uq: 'rate(container_cpu_usage_seconds_total{name="shop-shop-1"}[1m]) / 1', sq: 'rate(container_cpu_cfs_throttled_periods_total{name="shop-shop-1"}[1m]) / rate(container_cpu_cfs_periods_total{name="shop-shop-1"}[1m])', eq: null,
      sName: 'троттлинг', sUnit: 'периодов с паузой', sf: function (s) { return fmt(s, 0) + '%'; }, sBad: function (s) { return s >= 25 ? 2 : s >= 5 ? 1 : 0; } },
    { n: 'Память контейнера shop (лимит 512 МБ)', uq: 'container_memory_working_set_bytes{name="shop-shop-1"} / container_spec_memory_limit_bytes{name="shop-shop-1"}', sq: null, eq: 'increase(container_oom_events_total{name="shop-shop-1"}[10m])',
      eName: 'OOM-убийства', ef: function (e) { return fmt(e, 0); } },
    { n: 'CPU контейнера postgres (лимит 1 ядро)', uq: 'rate(container_cpu_usage_seconds_total{name="shop-postgres-1"}[1m]) / 1', sq: 'rate(container_cpu_cfs_throttled_periods_total{name="shop-postgres-1"}[1m]) / rate(container_cpu_cfs_periods_total{name="shop-postgres-1"}[1m])', eq: null,
      sName: 'троттлинг', sUnit: 'периодов с паузой', sf: function (s) { return fmt(s, 0) + '%'; }, sBad: function (s) { return s >= 25 ? 2 : s >= 5 ? 1 : 0; } },
    { n: 'Пул соединений shop (5 штук)', uq: '1 - shop_db_pool_available / shop_db_pool_size', sq: 'shop_db_pool_waiting', eq: 'sum(rate(http_requests_total{status="503"}[1m])) * 60',
      sName: 'очередь', sUnit: 'ждут соединение', sf: function (s) { return fmt(s, 0); }, sBad: function (s) { return s >= 1 ? 2 : 0; }, eName: '503 в минуту', ef: function (e) { return fmt(e, 0); } },
    { n: 'Диск хоста', uq: 'rate(node_disk_io_time_seconds_total[1m])', sq: 'rate(node_disk_io_time_weighted_seconds_total[1m])', eq: null,
      sName: 'очередь', sUnit: 'запросов в очереди', sf: function (s) { return fmt(s, 1); }, sBad: function (s) { return s >= 2 ? 2 : s >= 1 ? 1 : 0; } }
  ];
  // Значения [загрузка %, насыщение, ошибки] по ресурсам. null: у ресурса нет такой метрики.
  var SCN = {
    idle: { name: 'Покой', vals: [[6, 0.1, null], [4, 0, null], [38, null, 0], [3, 0, null], [20, 0, 0], [2, 0, null]],
      text: 'Всё спокойно: загрузка низкая, очередей и ошибок нет. Запомни эти цифры как «норму»: с ними будешь сравнивать.' },
    bcrypt: { name: 'Нагрузка на вход (bcrypt)', vals: [[36, 0.3, null], [99, 64, null], [42, null, 0], [8, 0, null], [20, 0, 0], [2, 0, null]],
      text: 'Хост загружен на 36%, и по нему можно решить, что запас большой. Но контейнер shop упёрся в свой лимит в одно ядро: загрузка 99%, и Docker паузами притормаживает его в 64% периодов. Узкое место: CPU контейнера shop, а не хоста.' },
    leak: { name: 'Утечка памяти', vals: [[18, 0.2, null], [35, 2, null], [94, null, 2], [5, 0, null], [15, 0, 0], [2, 0, null]],
      text: 'Процессор и пул в порядке, а память контейнера shop на 94% лимита, и уже было 2 убийства по памяти (OOM): ядро завершало процесс, Docker перезапускал контейнер. Узкое место: память shop.' },
    payment: { name: 'Медленная оплата', vals: [[7, 0.1, null], [12, 0, null], [40, null, 0], [4, 0, null], [100, 8, 12], [2, 0, null]],
      text: 'Процессоры почти простаивают, зато пул соединений занят на 100%, 8 запросов стоят в очереди и 12 в минуту получают 503. Сервис не считает, а ждёт: заказ держит соединение, пока медленная оплата не ответит. Узкое место: пул БД.' },
    index: { name: 'Запросы без индекса', vals: [[48, 0.5, null], [30, 1, null], [40, null, 0], [100, 58, null], [80, 0, 0], [6, 0.2, null]],
      text: 'Shop почти не напряжён, зато контейнер PostgreSQL упёрся в лимит ядра: загрузка 100%, троттлинг 58%. База перебирает таблицу целиком, и пул отдаёт соединения медленнее. Узкое место: CPU базы.' }
  };
  var ORDER = ['idle', 'bcrypt', 'leak', 'payment', 'index'];

  L.widgets['obs-use-board'] = function (host) {
    var key = SCN[host.dataset.scenario] ? host.dataset.scenario : 'bcrypt', chosen = key;
    var v = L.setup(host, host.dataset.title || 'Метод USE: где узкое место');
    var cur = SCN[key].vals.map(function (r) { return r.slice(); }), timer = 0;
    var ROWH = 70, HEAD = 4, geo = { colW: 100 };
    var tb = html('div'); v.stage.insertBefore(tb, v.stage.firstChild);
    var t = tabs(tb, 'Сценарий', ORDER.map(function (k) { return [k, SCN[k].name]; }), key, function (k) {
      ctl.pause(); key = chosen = k; cur = SCN[k].vals.map(function (r) { return r.slice(); }); draw(); describe();
    });
    function bad(i, c) {
      var r = RES[i], x = cur[i];
      if (c === 0) return x[0] >= 90 ? 2 : x[0] >= 70 ? 1 : 0;
      if (c === 1) return x[1] == null ? -1 : r.sBad(x[1]);
      return x[2] == null ? -1 : (x[2] > 0 ? 2 : 0);
    }
    function worst() {
      var best = 0, bi = 0;
      RES.forEach(function (r, i) { var s = Math.max(bad(i, 1), 0) * 3 + Math.max(bad(i, 2), 0) * 2 + bad(i, 0); if (s > best) { best = s; bi = i; } });
      return best >= 3 ? bi : -1;
    }
    var CL = ['danger', 'warning', 'ok'], lastW = -2;
    function cls(b) { return b === 2 ? 'danger' : b === 1 ? 'warning' : 'ok'; }
    function draw() {
      var W = v.canvas(HEAD + RES.length * ROWH + 4), colW = (W - 16) / 3; geo.colW = colW;
      var w = worst();
      if (w !== lastW) { lastW = w; describe(); }
      RES.forEach(function (r, i) {
        var y = HEAD + i * ROWH, x = cur[i];
        if (i === w) v.add('rect', { x: 2, y: y + 2, width: W - 4, height: ROWH - 4, rx: 8, class: 'danger zone' });
        if (i > 0) v.add('line', { x1: 8, x2: W - 8, y1: y, y2: y, class: 'grid' });
        v.label(8, y + 18, r.n, 'small' + (i === w ? ' danger' : ''), 'start');
        [['Загрузка', 0], ['Очередь', 1], ['Ошибки', 2]].forEach(function (c) {
          var cx = 8 + c[1] * colW, b = bad(i, c[1]);
          v.label(cx, y + 36, c[0], 'muted small', 'start');
          if (c[1] === 0) {
            v.add('rect', { x: cx, y: y + 42, width: colW - 14, height: 8, rx: 4, class: 'box' });
            v.add('rect', { x: cx, y: y + 42, width: Math.max(2, (colW - 14) * Math.min(100, x[0]) / 100), height: 8, rx: 4, class: cls(b) + ' fill' });
            v.label(cx, y + 66, fmt(x[0], 0) + '%', cls(b), 'start');
          } else {
            var raw = x[c[1]], txt = raw == null ? 'нет' : c[1] === 1 ? r.sf(raw) : r.ef(raw);
            var unit = raw == null ? '' : c[1] === 1 ? r.sName : r.eName;
            v.add('circle', { cx: cx + 5, cy: y + 46, r: 5, class: raw == null ? 'muted fill' : cls(b) + ' fill' });
            v.label(cx, y + 66, txt, raw == null ? 'muted' : cls(b), 'start');
            if (unit && colW > 150) v.label(cx + 8 + txt.length * 9, y + 66, unit, 'muted small', 'start');
          }
        });
      });
    }
    function describe() {
      var w = worst(), s = SCN[key];
      v.verdict(w < 0 ? 'ok' : 'danger', w < 0 ? 'Железо в порядке: ищи причину выше' : 'Узкое место: <b>' + esc(RES[w].n) + '</b>');
      v.explain('<p><b>Сценарий «' + esc(s.name) + '».</b> ' + esc(s.text) + '</p>' +
        '<p>' + (w < 0 ? 'Красных и жёлтых ресурсов нет: можно искать причину не в железе, а выше по стеку.' :
          'Подсвечен ресурс с самой плохой связкой «загрузка, очередь, ошибки»: <b>' + esc(RES[w].n) + '</b>.') + '</p>');
    }
    v.tryIt('нажимай сценарии и смотри не на самое большое число, а на очередь и ошибки. Загрузка 100% без очереди ещё не беда, а очередь при загрузке 40% говорит, что где-то есть упор, которого ты не видишь. Наведи на любую колонку: покажется запрос PromQL.');
    v.hover(function (e, q) {
      var i = Math.floor((q.y - HEAD) / ROWH), c = Math.floor((q.x - 8) / geo.colW);
      if (i < 0 || i >= RES.length) return v.hideTip();
      c = Math.max(0, Math.min(2, c));
      var r = RES[i], p = [r.uq, r.sq, r.eq][c], nm = ['Загрузка (utilization)', 'Очередь, насыщение (saturation)', 'Ошибки (errors)'][c];
      v.showTip('<b>' + esc(r.n) + '</b><br>' + nm + '<br>' + (p ? '<code>' + esc(p) + '</code>' : 'для этого ресурса отдельной метрики нет, смотри на другие колонки'), e.clientX, e.clientY);
    });
    function still() { key = chosen; t.set(key); cur = SCN[key].vals.map(function (r) { return r.slice(); }); draw(); describe(); }
    var ctl = L.animate(v, function (dt) {
      timer += dt;
      if (timer > 4.5) {
        if (key === ORDER[ORDER.length - 1]) return false;
        timer = 0; key = ORDER[ORDER.indexOf(key) + 1]; t.set(key); describe();
      }
      var tgt = SCN[key].vals, k = Math.min(1, dt * 3);
      cur.forEach(function (row, i) { row.forEach(function (x, j) { var g = tgt[i][j]; row[j] = g == null ? null : (x == null ? g : lerp(x, g, k)); }); });
      draw();
    }, still, function () { timer = 0; key = ORDER[0]; t.set(key); describe(); });
    draw(); describe(); v.onResize(draw);
  };

  /* ---------- obs-log-query ---------- */
  var LOGS = null;
  function buildLogs() {
    if (LOGS) return LOGS;
    var r = rng(3), out = [], hex = '0123456789abcdef';
    var routes = [['GET', '/api/products', 35, 8, 25], ['GET', '/api/products/{id}', 30, 4, 12], ['POST', '/api/login', 8, 180, 260],
      ['POST', '/api/cart/items', 12, 5, 15], ['POST', '/api/orders', 15, 55, 90]];
    function rid() { var s = ''; for (var i = 0; i < 12; i++) s += hex[Math.floor(r() * 16)]; return s; }
    for (var t = 0; t < 120; t++) {
      var n = 1 + Math.floor(r() * 2.4);
      for (var k = 0; k < n; k++) {
        var x = r() * 100, acc = 0, rt = routes[0];
        for (var j = 0; j < routes.length; j++) { acc += routes[j][2]; if (x < acc) { rt = routes[j]; break; } }
        var ms = rt[3] + r() * (rt[4] - rt[3]), status = rt[1] === '/api/orders' ? 201 : 200, level = 'INFO', err = null;
        if (rt[1] === '/api/orders' && t >= 60 && t < 100) { status = 502; ms = 205 + r() * 30; level = 'ERROR'; err = 'payment failed'; }
        if (rt[1] === '/api/login' && t >= 18 && t < 24 && r() < 0.5) { ms = 1100 + r() * 300; level = 'WARNING'; }
        out.push({ t: t + r() * 0.99, level: level, method: rt[0], route: rt[1], status: status, ms: Math.round(ms * 100) / 100, rid: rid(), err: err,
          user: rt[1] === '/api/products' || rt[1] === '/api/products/{id}' ? null : 1 + Math.floor(r() * 1000) });
      }
    }
    LOGS = out; return out;
  }
  function logLine(e) {
    var s = '{"ts":"12:0' + Math.floor(e.t / 60) + ':' + (e.t % 60 < 10 ? '0' : '') + Math.floor(e.t % 60) + '","level":"' + e.level + '","msg":"Запрос завершён","method":"' + e.method +
      '","route":"' + e.route + '","status":' + e.status + ',"duration_ms":' + e.ms + ',"request_id":"' + e.rid + '"';
    if (e.user) s += ',"user_id":' + e.user;
    if (e.err) s += ',"error":"' + e.err + '"';
    return s + '}';
  }

  L.widgets['obs-log-query'] = function (host) {
    var U = window.LTUI, preset = host.dataset.preset === 'errors';
    var f = { level: preset ? 'ERROR' : '', text: '', route: '', status: '' };
    var logs = buildLogs(), SPEED = 6, TOTAL = 120, B = 10, NB = TOTAL / B, now = 0, view = 'loki';
    var v = U.begin(host, 'Поток логов «Магазина» и запрос LogQL', { app: 'grafana', crumbs: ['Explore', 'Loki'], view: view,
      views: [{ id: 'kibana', name: 'Kibana' }, { id: 'loki', name: 'Loki' }], onView: function (m) { view = m; build(); refresh(); } });
    var body = v.ui.body; body.classList.add('obsb-logs'); body.appendChild(html('h4', v.title, 'ui-title'));
    var tb = html('div', undefined, 'obsb-f'); body.appendChild(tb);
    function group(title, key, options) {
      var g = html('span', title), btns = []; g.setAttribute('role', 'group'); g.setAttribute('aria-label', title);
      options.forEach(function (o) {
        var b = html('button', o[1], 'ui-toggle'); b.type = 'button'; b.setAttribute('aria-pressed', String(o[0] === f[key]));
        b.addEventListener('click', function () { f[key] = o[0]; btns.forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); refresh(); });
        btns.push(b); g.appendChild(b);
      });
      tb.appendChild(g);
    }
    group('Уровень', 'level', [['', 'любой'], ['ERROR', 'ERROR'], ['WARNING', 'WARNING']]);
    group('Текст в строке', 'text', [['', 'нет'], ['payment', 'payment']]);
    group('Поле route', 'route', [['', 'нет'], ['/api/orders', '/api/orders']]);
    group('Поле status', 'status', [['', 'нет'], ['>= 500', '>= 500']]);
    var out = html('div'); body.appendChild(out);
    function match(e) {
      if (f.level && e.level !== f.level) return false;
      if (f.text && logLine(e).indexOf(f.text) < 0) return false;
      if (f.route && e.route !== f.route) return false;
      if (f.status && !(e.status >= 500)) return false;
      return true;
    }
    function query() {
      var sel = '{service="shop"' + (f.level ? ',level="' + f.level + '"' : '') + '}', q = sel;
      if (f.text) q += ' |= "' + f.text + '"';
      if (f.route || f.status) q += ' | json';
      if (f.route) q += ' | route="' + f.route + '"';
      if (f.status) q += ' | status ' + f.status;
      return q;
    }
    var LV = [['ERROR', 'red', 'error'], ['WARNING', 'yellow', 'warn'], ['INFO', 'green', 'info']];
    function levelOf(e) { return e.level === 'ERROR' ? LV[0] : e.level === 'WARNING' ? LV[1] : LV[2]; }
    function counts() {
      var all = [], hit = [], by = [], i;
      for (i = 0; i < NB; i++) { all.push(0); hit.push(0); by.push({}); }
      logs.forEach(function (e) {
        if (e.t > now) return; var b = Math.min(NB - 1, Math.floor(e.t / B)); all[b]++;
        if (match(e)) { hit[b]++; by[b][e.level] = (by[b][e.level] || 0) + 1; }
      });
      return { all: all, hit: hit, by: by };
    }
    var queries, total, chips, hist, rows, empty;
    function queryLine(tag, source) {
      var row = html('div', undefined, 'ui-query'), code = html('code'); row.appendChild(html('b', tag)); row.appendChild(html('span', source, 'ui-ds')); row.appendChild(code);
      queries.appendChild(row); return code;
    }
    var codes = [];
    // Каркас вида: запрос, счётчик, гистограмма и строки. Содержимое обновляет draw().
    function build() {
      out.replaceChildren(); v.ui.setApp(view === 'loki' ? 'grafana' : 'kibana'); v.ui.setCrumbs(view === 'loki' ? ['Explore', 'Loki'] : ['Discover']);
      queries = html('div'); out.appendChild(queries);
      if (view === 'loki') codes = [queryLine('A', 'Запрос логов'), queryLine('B', 'Для графика')];
      else {
        var top = html('div', undefined, 'ui-search'), kql = html('div', undefined, 'ui-kql'), code = html('code');
        top.appendChild(html('span', 'logs-*', 'ui-chip')); kql.appendChild(U.icon('search')); kql.appendChild(code); top.appendChild(kql); queries.appendChild(top); codes = [code];
      }
      var head = html('div', undefined, 'ui-hits'); total = html('b'); chips = html('span', undefined, 'ui-lv'); head.appendChild(total); head.appendChild(chips);
      head.appendChild(html('span', 'строк за 10 с, серое: весь поток', 'ts')); out.appendChild(head);
      hist = html('div', undefined, 'ui-hist'); hist.setAttribute('role', 'img');
      for (var i = 0; i < NB; i++) {
        var col = html('span'); col.dataset.i = i;
        LV.concat([['rest', 'gray', 'rest']]).forEach(function (l) { var s = html('i', undefined, 'l-' + l[2] + ' c-' + l[1]); s.style.height = '0'; col.appendChild(s); });
        hist.appendChild(col);
      }
      U.point(hist, function (e) {
        var col = e.target.closest('.ui-hist > span'); if (!col) return v.hideTip();
        var c = counts(), i = +col.dataset.i;
        v.showTip('<b>' + mmss(i * B) + ' - ' + mmss((i + 1) * B) + '</b><br>всего строк: ' + c.all[i] + '<br>подошло под запрос: ' + c.hit[i], e.clientX, e.clientY);
      }, v.hideTip);
      out.appendChild(hist);
      var axis = html('div', undefined, 'ui-axis'); [0, TOTAL / 2, TOTAL].forEach(function (t) { axis.appendChild(html('span', mmss(t))); }); out.appendChild(axis);
      rows = html('div', undefined, 'ui-docs is-in'); out.appendChild(rows);
      empty = html('div', 'Подходящих строк пока нет.', 'ui-foot'); out.appendChild(empty);
    }
    function rowOf(e) {
      if (e.row && e.rowView === view) return e.row;
      var wrap = html('div', undefined, 'ui-docwrap c-' + levelOf(e)[1]), row, msg;
      if (view === 'loki') {
        row = html('div', undefined, 'ui-loki'); row.appendChild(html('span', mmss(e.t), 'ts')); row.appendChild(html('span', logLine(e), 'msg'));
      } else {
        row = html('div', undefined, 'ui-doc'); row.appendChild(html('span', mmss(e.t), 'ts')); msg = html('span', undefined, 'doc');
        var doc = JSON.parse(logLine(e));
        msg.innerHTML = ['level', 'route', 'status', 'error', 'duration_ms', 'method', 'msg', 'request_id', 'user_id'].filter(function (k) { return k in doc; })
          .map(function (k) { return '<b>' + k + '</b> ' + esc(String(doc[k])); }).join(' ');
        row.appendChild(msg);
      }
      wrap.appendChild(row); e.row = wrap; e.rowView = view; return wrap;
    }
    function draw() {
      var c = counts(), mx = 1, i;
      for (i = 0; i < NB; i++) mx = Math.max(mx, c.all[i]);
      var ymax = L.scale(mx, true).max;
      Array.prototype.forEach.call(hist.children, function (col, k) {
        LV.forEach(function (l, j) { col.children[j].style.height = (c.by[k][l[0]] || 0) / ymax * 100 + '%'; });
        col.children[LV.length].style.height = (c.all[k] - c.hit[k]) / ymax * 100 + '%';
      });
      var shown = logs.filter(function (e) { return e.t <= now && match(e); });
      total.textContent = view === 'loki' ? 'Logs volume, строк: ' + shown.length : shown.length + (shown.length === 1 ? ' hit' : ' hits');
      hist.setAttribute('aria-label', 'Гистограмма: подошло строк ' + shown.length);
      chips.replaceChildren();
      LV.forEach(function (l) {
        var n = shown.filter(function (e) { return e.level === l[0]; }).length; if (!n) return;
        var chip = html('span', undefined, 'c-' + l[1]); chip.appendChild(html('i')); chip.appendChild(document.createTextNode(l[2] + ' ' + n)); chips.appendChild(chip);
      });
      // Новые строки сверху, уже показанные остаются на месте.
      var tail = shown.slice(-6).reverse().map(rowOf);
      Array.prototype.slice.call(rows.children).forEach(function (el) { if (tail.indexOf(el) < 0) rows.removeChild(el); });
      tail.forEach(function (el, k) { if (rows.children[k] !== el) rows.insertBefore(el, rows.children[k] || null); });
      empty.hidden = tail.length > 0;
    }
    function describe() {
      var seen = logs.filter(function (e) { return e.t <= now; }), hit = seen.filter(match), q = query();
      if (view === 'loki') { codes[0].innerHTML = U.highlight(q); codes[1].innerHTML = U.highlight('sum(count_over_time(' + q + ' [10s]))'); }
      // Фильтр строки без поля в KQL пишется просто текстом.
      else codes[0].innerHTML = U.highlight(U.toKql(q).replace('message : "', '"'));
      var errs = seen.filter(function (e) { return e.level === 'ERROR'; }).length;
      v.verdict(errs ? 'danger' : 'ok', 'Подошло строк: <b>' + hit.length + '</b> из ' + seen.length + (errs ? ', ошибок ' + errs : ', ошибок нет'));
      v.explain('<p>Подошло <b>' + hit.length + '</b> строк из <b>' + seen.length + '</b> (' + fmt(seen.length ? hit.length / seen.length * 100 : 0, 0) + '%). ' +
        (now < 60 ? 'Пока всё спокойно: ошибок нет, поток ровный.' :
          errs ? 'С 1:00 по 1:40 заказы падали: ' + errs + ' строк с ERROR. В общем потоке (серые столбики) этого почти не видно: запросов столько же, просто часть из них неудачные. Фильтр «уровень ERROR» показывает провал сразу.' : '') + '</p>' +
        (view === 'loki' ? '<p>Метка в фигурных скобках (<code>service</code>, <code>level</code>) выбирает потоки целиком и работает быстро. Всё после неё (<code>|=</code>, <code>| json</code>) перебирает текст строк и тратит больше времени.</p>' :
          '<p>В Kibana тот же запрос пишется на KQL: <code>поле : значение</code>, условия соединяет <code>and</code>. Поля разобраны заранее, когда строка попала в хранилище, поэтому отдельного <code>| json</code> здесь нет.</p>'));
    }
    function refresh() { draw(); describe(); }
    v.tryIt('включи «ERROR» и посмотри на провал на графике. Потом сними «уровень» и поставь «Поле status >= 500»: запрос изменится (в Loki появится ещё и <code>| json</code>), а результат тот же. Наведи на любой столбик: увидишь счёт за эти 10 секунд.');
    function still() { now = TOTAL; refresh(); }
    build();
    var ctl = L.animate(v, function (dt) {
      now = Math.min(TOTAL, now + dt * SPEED); draw();
      if (Math.floor(now) % 3 === 0) describe();
      if (now >= TOTAL) { describe(); return false; }
    }, still, function () { now = 0; });
    refresh();
  };

  /* ---------- obs-alert-life ---------- */
  L.widgets['obs-alert-life'] = function (host) {
    var thr = num(host.dataset.threshold, 5, 1, 50), hold = num(host.dataset['for'], 120, 0, 300);
    var STEP = 5, T = 600, N = T / STEP, SPEED = 30, GW = 10, dip = false, now = 0;
    var U = window.LTUI, v = U.begin(host, 'Жизнь алерта: pending, firing и for', { app: 'grafana', crumbs: ['Alerting', 'Alert rules'] });
    var base = (function () {
      var r = rng(5), a = [];
      for (var i = 0; i <= N; i++) {
        var t = i * STEP, y = 0.6 + r() * 1.6;
        if (t >= 100 && t < 140) y = 22 + r() * 10;
        else if (t >= 250 && t < 450) y = Math.min(1, (t - 250) / 15) * (30 + r() * 10) + y;
        else if (t >= 450 && t < 480) y = 14 * (480 - t) / 30 + y;
        a.push(y);
      }
      return a;
    })();
    function val(i) { var t = i * STEP; return dip && t >= 340 && t < 350 ? 2.4 : base[i]; }
    function run() {
      var st = [], start = null, ep = { fires: [], resets: 0 }, firing = false;
      for (var i = 0; i <= N; i++) {
        var t = i * STEP, on = val(i) > thr, s;
        if (on) {
          if (start === null) start = t;
          s = t - start >= hold ? 'firing' : 'pending';
          if (s === 'firing' && !firing) { ep.fires.push(t); firing = true; }
        } else {
          if (start !== null && !firing) ep.resets++;
          start = null; firing = false; s = 'inactive';
        }
        st.push(s);
      }
      if (start !== null && !firing) ep.resets++;
      ep.st = st; return ep;
    }
    var res = run();
    // Когда алерт загорелся в промежутке [a, b] включительно.
    function fireIn(a, b) { for (var i = 0; i < res.fires.length; i++) if (res.fires[i] >= a && res.fires[i] <= b) return res.fires[i]; return null; }
    function stateAt(t) { return res.st[Math.max(0, Math.min(N, Math.round(t / STEP)))]; }
    function burning(t) { return stateAt(t - STEP) === 'firing' && stateAt(t) === 'firing'; }  // горел ещё до этой секунды
    var STATE = { inactive: { name: 'Inactive', color: 'gray' }, pending: { name: 'Pending', color: 'yellow' }, firing: { name: 'Firing', color: 'red' } };
    var xs = base.map(function (_, i) { return mmss(i * STEP); });
    function values() { return base.map(function (_, i) { return val(i); }); }
    var box = U.panelHead(v.title, 'value > ' + thr); v.ui.body.appendChild(box);
    var code = box.querySelector('.ui-query code');
    var opt = { title: v.title, xs: xs, series: [{ name: 'доля ошибок', values: values(), color: 'blue' }], unit: '%', max: 50, xEvery: 24,
      thresholds: [{ value: thr, color: 'red', label: 'порог' }], legend: false, noPoints: true, reveal: false, height: 230,
      tipExtra: function (i) {
        var j = i; if (res.st[i] !== 'pending') return '';
        while (j > 0 && res.st[j - 1] === 'pending') j--;
        return '<span class="ui-tip-ann">ждёт уже ' + fmt((i - j) * STEP, 0) + ' с из ' + fmt(hold, 0) + '</span>';
      } };
    // Запрос, порог, полоса состояний и уведомления по текущим настройкам.
    function apply() {
      opt.thresholds[0].value = thr;
      opt.states = res.st.map(function (s) { return STATE[s]; });
      opt.notify = res.fires.filter(function (t) { return t + GW <= T && stateAt(t + GW) === 'firing'; }).map(function (t) { return (t + GW) / STEP; });
      code.innerHTML = U.highlight('value > ' + thr + '  for: ' + hold + 's  group_wait: ' + GW + 's');
    }
    apply();
    var chart = U.timeseries(box, opt, U.tip(v));
    function draw() { chart.reveal(now / T); }
    function describe() {
      var reached = false; for (var q = 20; q < 28; q++) if (base[q] > thr) reached = true;
      var spike = fireIn(100, 140), inc = fireIn(250, 480), low = 'алерт горел ещё до этого: порог такой низкий, что хватает обычного шума.', s = [];
      s.push('Порог <b>' + fmt(thr, 0) + '%</b>, <code>for</code> <b>' + fmt(hold, 0) + ' с</b>. Всплеск в 1:40-2:20 длится 40 с: ' +
        (spike !== null ? 'он продержался дольше <code>for</code>, и алерт загорелся (firing) в ' + mmss(spike) + '. Это ложная тревога на пустом месте.' :
          burning(100) ? low : reached ? 'он короче <code>for</code>, алерт побывал в pending и погас, никого не разбудив.' : 'до порога метрика не дошла.'));
      s.push(inc !== null ? 'Настоящая поломка началась в 4:10, алерт загорелся в <b>' + mmss(inc) + '</b>, то есть через <b>' + fmt(inc - 250, 0) + ' с</b>, ' + (stateAt(inc + GW) === 'firing' ? 'а уведомление ушло ещё через ' + GW + ' с (<code>group_wait</code>).' : 'но погас раньше, чем прошли ' + GW + ' с <code>group_wait</code>, и уведомление не ушло.') :
          burning(250) ? 'Настоящая поломка началась в 4:10, но ' + low :
        'Настоящая поломка началась в 4:10, но алерт <b>не загорелся</b>: условие нарушалось недостаточно долго подряд.');
      if (res.resets > 0) s.push('Ожидание (pending) сбрасывалось ' + res.resets + ' раз(а): стоило метрике один раз вернуться под порог, отсчёт <code>for</code> начинался заново.');
      v.verdict(inc === null || spike !== null ? (inc === null ? 'danger' : 'warning') : 'ok', inc === null ? (burning(250) ? 'Порог слишком низкий: алерт горит от обычного шума' : 'Поломка пропущена: алерт не загорелся') : spike !== null ? 'Поломка поймана, но была и ложная тревога' : 'Поломка поймана через <b>' + fmt(inc - 250, 0) + ' с</b>, ложных тревог нет');
      v.explain('<p>' + s.join('</p><p>') + '</p>');
    }
    function refresh() { res = run(); apply(); chart.setValues([values()], 250); describe(); }
    v.slider('Порог', 1, 50, 1, thr, function (n) { thr = n; refresh(); }, '%');
    v.slider('for', 0, 300, 10, hold, function (n) { hold = n; refresh(); }, 'с');
    var dipBtn = v.button('Провал метрики внутри поломки: выкл', function () {
      dip = !dip; dipBtn.textContent = 'Провал метрики внутри поломки: ' + (dip ? 'вкл' : 'выкл'); refresh();
    });
    v.tryIt('поставь <code>for</code> = 0: первый же всплеск разбудит дежурного. Подними до 120 с: всплеск пропадёт, но настоящая поломка загорится не сразу. Включи «провал» и посмотри, как короткий провал под порог откладывает алерт. Наведи на любое место графика: увидишь значение и состояние.');
    function still() { now = T; draw(); describe(); }
    var ctl = L.animate(v, function (dt) {
      now = Math.min(T, now + dt * SPEED); draw();
      if (now >= T) return false;
    }, still, function () { now = 0; draw(); });
    if (ctl.reduced) now = T;
    draw(); describe();
  };
})();
