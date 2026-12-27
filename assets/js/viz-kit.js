/* Общий набор визуализаций «как в рабочих системах». Подключается после viz.js, стили в assets/css/viz-kit.css.
   Данные берутся из data-атрибутов (JSON в одинарных кавычках), числа учебные.
   Справочник с примерами каждого шаблона: load-tester/viz-demo.md, правила выбора: AUTHORING.md, «Визуал».

   chart, ui-panel  панель Grafana: линии, столбцы, накопление, пороги, аннотации, масштаб выделением
   ui-stat          Stat, Gauge и Bar gauge из Grafana
   ui-table         вкладка Table: результат запроса строками
   ui-dashboard     дашборд Grafana из панелей с общим перекрестием
   ui-logs          логи: Kibana Discover, переключатель на Grafana Loki
   ui-trace         трейс: Jaeger, переключатель на Grafana Tempo
   ui-alert         жизнь алерта: Inactive, Pending, Firing, Resolved
   ui-alerts        список алертов Alertmanager
   ui-targets       Status -> Targets в Prometheus
   ui-terminal      терминал: команда печатается, вывод появляется следом
   ui-pipeline      CI: GitHub Actions или GitLab CI
   ui-gitops        дерево ресурсов Argo CD
   ui-locust        веб-интерфейс Locust

   Виджеты тем берут те же детали из window.LTUI: chrome, timeseries, stats, logs, trace, table, graph. */
(function () {
  'use strict';
  var L = window.LTViz;
  if (!L) return;
  var esc = L.esc, fmt = L.fmt, json = L.json, node = L.node, W = L.widgets;
  var COLORS = ['green', 'yellow', 'blue', 'orange', 'red', 'purple'];
  var CHART_COLORS = ['orange', 'blue', 'purple', 'yellow', 'red', 'green'];
  var seq = 0;

  /* ---------- Мелочи ---------- */
  function h(tag, cls, text) { return L.html(tag, text, cls); }
  function put(parent) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]); return parent; }
  function isNum(n) { return typeof n === 'number' && Number.isFinite(n); }
  function colorOf(c, i, set) { return COLORS.indexOf(c) >= 0 || c === 'gray' ? c : (set || COLORS)[i % COLORS.length]; }
  function reduced() { return L.motion.matches || !('IntersectionObserver' in window); }
  function need(ok, message) { if (!ok) throw new Error(message); }
  function array(value, what) {
    var a = json(value, null);
    if (!Array.isArray(a) && typeof value === 'string' && value.trim()) a = value.split(',').map(function (s) { return s.trim(); });
    need(Array.isArray(a) && a.length, what + ': нужен непустой список.');
    return a;
  }
  // Перед печатью всё, что движется или ждёт показа, сразу встаёт в конечный вид.
  var printing = false, live = [];
  addEventListener('beforeprint', function () { printing = true; live.slice().forEach(function (f) { f(); }); });
  addEventListener('afterprint', function () { printing = false; });
  // Плавный переход: fn получает 0..1 с замедлением в конце. Возвращает функцию отмены.
  function tween(ms, fn, done) {
    if (L.motion.matches || printing) { fn(1); if (done) done(); return function () {}; }
    var t0 = 0, raf;
    function drop() { cancelAnimationFrame(raf); live = live.filter(function (f) { return f !== end; }); }
    function end() { drop(); fn(1); if (done) done(); }
    raf = requestAnimationFrame(function step(t) {
      t0 = t0 || t; var k = Math.min(1, (t - t0) / ms); if (k === 1) return end();
      fn(1 - Math.pow(1 - k, 3)); raf = requestAnimationFrame(step);
    });
    live.push(end); return drop;
  }
  // Один раз, когда блок впервые виден (или страницу печатают).
  function once(el, fn) {
    var io, ran = false;
    function go() { if (ran) return; ran = true; io.disconnect(); removeEventListener('beforeprint', go); fn(); }
    io = new IntersectionObserver(function (e) { if (e.some(function (x) { return x.isIntersecting; })) go(); }, { rootMargin: '0px 0px -8% 0px' });
    io.observe(el); addEventListener('beforeprint', go);
  }
  var ruler = document.createElement('canvas').getContext('2d');
  function textW(s, size) { if (!ruler) return String(s).length * 6.8; ruler.font = (size || 12) + 'px Inter, system-ui, sans-serif'; return ruler.measureText(s).width; }
  function wrapText(s, width) {
    var lines = [], line = '';
    String(s).split(/\s+/).forEach(function (w) { var t = line ? line + ' ' + w : w; if (line && textW(t) > width) { lines.push(line); line = w; } else line = t; });
    if (line) lines.push(line); return lines;
  }
  // Число и единица раздельно: «2,4» и «%», «3,2» и «MB».
  function parts(n, unit) {
    if (n == null) return ['—', ''];
    var a = Math.abs(n);
    if (unit === 'B') {
      var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
      while (a >= 1024 && i < 4) { a /= 1024; n /= 1024; i++; }
      return [fmt(n, a < 10 && i ? 1 : 0), u[i]];
    }
    // проценты точнее: для SLO 98,97% и 99% это разные вещи
    if ((unit || '').trim() === '%') return [fmt(n, a >= 90 && a < 100 ? 3 : a >= 0.1 || a === 0 ? 2 : 4), '%'];
    return [fmt(n, a >= 100 ? 0 : a >= 10 ? 1 : a >= 0.1 || a === 0 ? 2 : 4), (unit || '').trim()];
  }
  function fv(n, unit) { var p = parts(n, unit); return p[1] ? p[0] + (p[1] === '%' ? '' : '\u00a0') + p[1] : p[0]; }
  function dur(ms) { return ms >= 60000 ? fmt(ms / 60000, 1) + 'm' : ms >= 1000 ? fmt(ms / 1000, 2) + 's' : ms >= 10 ? fmt(ms, 0) + 'ms' : fmt(ms, 1) + 'ms'; }
  function marked(s, list) {
    list = (list || []).filter(Boolean).map(String).sort(function (a, b) { return b.length - a.length; }); s = String(s); if (!list.length) return esc(s);
    var out = '', at = 0, re = new RegExp(list.map(function (m) { return m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|'), 'g'), m;
    while ((m = re.exec(s))) { out += esc(s.slice(at, m.index)) + '<mark>' + esc(m[0]) + '</mark>'; at = m.index + m[0].length; }
    return out + esc(s.slice(at));
  }
  function button(cls, text, fn, title) {
    var b = h('button', cls, text); b.type = 'button'; if (title) { b.title = title; b.setAttribute('aria-label', title); }
    if (fn) b.addEventListener('click', fn); return b;
  }
  // Подсказка уходит вместе с мышью, а после касания остаётся, пока не тронут что-то другое.
  var held = null;
  document.addEventListener('pointerdown', function (e) { if (held && !held.el.contains(e.target)) { held.hide(); held = null; } }, true);
  function away(el, hide) { el.addEventListener('pointerleave', function (e) { if (e.pointerType === 'touch') held = { el: el, hide: hide }; else hide(); }); }
  function point(el, show, hide) { el.addEventListener('pointermove', show); el.addEventListener('pointerdown', show); away(el, hide); }
  function onKey(el, fn) {
    el.tabIndex = 0; el.setAttribute('role', 'button');
    el.addEventListener('click', fn);
    el.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); fn(e); } });
  }
  var PATHS = {
    check: 'M3.5 8.5l3 3 6-7', cross: 'M4 4l8 8M12 4l-8 8', chev: 'M6 3.5L10.5 8 6 12.5', clock: 'M8 1.8a6.2 6.2 0 100 12.4A6.2 6.2 0 008 1.8zM8 4.6V8l2.4 1.6',
    search: 'M7 2.5a4.5 4.5 0 100 9 4.5 4.5 0 000-9zM10.4 10.4l3.1 3.1', sync: 'M13 5.5A5.5 5.5 0 003 6M3 3v3h3M3 10.5A5.5 5.5 0 0013 10M13 13v-3h-3',
    skip: 'M4.5 4.5l7 7M8 1.8a6.2 6.2 0 100 12.4A6.2 6.2 0 008 1.8z', plus: 'M8 3.5v9M3.5 8h9', minus: 'M3.5 8h9', bang: 'M8 3.5v5.5M8 11.8v.4', heart: 'M8 13.3S2.2 9.8 2.2 6A3 3 0 018 4.7 3 3 0 0113.8 6c0 3.800-5.800 7.300-5.800 7.300z'
  };
  function icon(name, cls) {
    var s = node('svg', { viewBox: '0 0 16 16', class: 'ui-i' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true' });
    s.appendChild(node('path', { d: PATHS[name] })); return s;
  }

  /* ---------- Каркас окна: шапка системы, крошки, содержимое ----------
     o: app, crumbs, time, views [{id, name}], view, onView(id) */
  var APPS = { grafana: 'Grafana', kibana: 'Kibana', jaeger: 'Jaeger', prometheus: 'Prometheus', alertmanager: 'Alertmanager', github: 'GitHub Actions', gitlab: 'GitLab CI', argo: 'Argo CD', locust: 'Locust', terminal: 'Терминал' };
  function chrome(stage, o) {
    stage.classList.add('ui'); stage.dataset.app = o.app;
    var win = h('div', 'ui-win' + (o.bare ? ' bare' : '')), bar = h('div', 'ui-bar'), name = h('span', 'ui-app', APPS[o.app] || o.app), crumbs = h('span', 'ui-crumbs');
    put(bar, h('i', 'ui-logo'), name, crumbs);
    function setCrumbs(list) { crumbs.replaceChildren(); (list || []).forEach(function (c) { crumbs.appendChild(h('span', '', c)); }); }
    setCrumbs(o.crumbs);
    if (o.views) {
      var sw = h('span', 'ui-switch'); sw.setAttribute('role', 'group'); sw.setAttribute('aria-label', 'В какой системе показать');
      o.views.forEach(function (x) {
        var b = button('', x.name, function () {
          sw.querySelectorAll('button').forEach(function (q) { q.setAttribute('aria-pressed', q === b); }); o.onView(x.id);
        });
        b.setAttribute('aria-pressed', x.id === o.view); sw.appendChild(b);
      });
      bar.appendChild(sw);
    }
    if (o.time) { var t = h('span', 'ui-time'); put(t, icon('clock'), h('span', '', o.time)); bar.appendChild(t); }
    var body = h('div', 'ui-body'); put(win, bar, body);
    stage.insertBefore(win, stage.firstChild);
    return { win: win, bar: bar, body: body, setCrumbs: setCrumbs, setApp: function (a) { stage.dataset.app = a; name.textContent = APPS[a] || a; } };
  }
  function begin(host, title, o) {
    host.classList.add('is-ui');
    var v = L.setup(host, host.dataset.title || title), t = host.querySelector('.viz-title'); if (t) t.remove();
    v.ui = chrome(v.stage, o); v.title = host.dataset.title || title; return v;
  }
  // data-level: ok, warning или danger красит вывод. Своё пояснение урока видно сразу. Общее «как это читать» одинаково на всех страницах и ждёт в «Подробнее».
  function finish(host, v, explain, tip, kind, short) {
    kind = host.dataset.level || kind; need(!kind || ['ok', 'warning', 'danger'].indexOf(kind) >= 0, 'data-level: ok, warning или danger.');
    var own = host.dataset.explain, how = [explain, tip ? '<b>Можно:</b> ' + tip : ''].filter(Boolean).join('<br>');
    if (own) { if (kind) v.verdict(kind, L.headline(esc(own))[0]); v.explain(kind ? L.headline(esc(own))[1] : esc(own)); }
    else if (how) { v.verdict(kind, short || ''); v.explain(how); }
    v.tryIt(host.dataset.try ? esc(host.dataset.try) : '');
  }
  function tipOf(v) { return { show: v.showTip, hide: v.hideTip }; }

  /* ---------- Подсветка запросов: PromQL, LogQL, KQL ---------- */
  function highlight(q) {
    var re = /("(?:[^"\\]|\\.)*"|`[^`]*`)|(\b\d[\d.]*(?:ms|[smhdw])?\b)|(\b(?:and|or|not|by|without|on|ignoring|unless|json|logfmt|line_format|offset|bool)\b)|([A-Za-z_][\w:.]*)(?=\s*\()|([A-Za-z_@][\w.@]*)(?=\s*(?:=~|!~|!=|=|:|>=|<=|>|<))|([\w:]+|\s+|[^\w\s])/g, out = '', m;
    while ((m = re.exec(q))) {
      var c = m[1] ? 's' : m[2] ? 'n' : m[3] ? 'k' : m[4] ? 'f' : m[5] ? 'l' : '';
      out += c ? '<span class="q-' + c + '">' + esc(m[0]) + '</span>' : esc(m[0]);
    }
    return out;
  }
  function queryRow(query, source) {
    var row = h('div', 'ui-query'), code = h('code'); code.innerHTML = highlight(query);
    put(row, h('b', '', 'A'), h('span', 'ui-ds', source), code); return row;
  }
  // LogQL -> KQL для простых запросов уроков: селектор, фильтры строк и полей. rest: что перевести не вышло, тогда нужен data-kql.
  function kqlOf(q) {
    var STR = '"(?:[^"\\\\]|\\\\.)*"', COND = '([\\w.]+)\\s*(=~|!~|!=|==|>=|<=|=|>|<)\\s*(' + STR + '|[\\w.]+)', out = [], bad = '', m;
    var rest = q.replace(/`[^`]*`/g, function (s) { return JSON.stringify(s.slice(1, -1)); });
    function take(re) { m = new RegExp('^\\s*' + re).exec(rest); if (m) rest = rest.slice(m[0].length); return m; }
    function cond(k, op, raw) {
      if (op === '=~' || op === '!~') {
        var val = raw.replace(/^"|"$/g, '').replace(/^\(\?i\)/, '').replace(/\\+([./-])/g, '$1'), cls = /^([1-5])(?:\.\.|\.\+|\.\*)$/.exec(val), s;
        var alt = val.split('|').map(function (a) { a = a.replace(/\.[+*]/g, '*'); if (/[\\[\](){}^$?+]/.test(a)) bad = raw; return a.indexOf('*') >= 0 ? a : '"' + a + '"'; });
        s = cls ? '(' + k + ' >= ' + cls[1] + '00 and ' + k + ' < ' + (+cls[1] + 1) + '00)' : k + ' : ' + (alt.length > 1 ? '(' + alt.join(' or ') + ')' : alt[0]);
        return (op === '!~' ? 'not ' : '') + s;
      }
      if (op === '=' || op === '==') return k + ' : ' + raw;
      if (op === '!=') return 'not ' + k + ' : ' + raw;
      return k + ' ' + op + ' ' + raw;
    }
    if (take('\\{((?:' + STR + '|[^}"])*)\\}')) m[1].replace(/([\w.]+)\s*(=~|!~|!=|=)\s*("(?:[^"\\]|\\.)*")/g, function (_, k, op, x) { out.push(cond(k, op, x)); return ''; });
    while (rest.trim()) {
      if (take('(\\|=|\\|~|!=|!~)\\s*(' + STR + ')')) out.push((m[1].charAt(0) === '!' ? 'not ' : '') + (m[1].charAt(1) === '~' ? cond('message', '=~', m[2]) : m[2]));
      else if (take('\\|\\s*(?:json|logfmt|unpack|line_format\\s+' + STR + ')(?![\\w.])')) continue;
      else if (take('\\|\\s*' + COND)) {
        var s = cond(m[1], m[2], m[3]), or = false;
        while (take('(and|or|,)\\s*' + COND)) { or = or || m[1] === 'or'; s += (m[1] === 'or' ? ' or ' : ' and ') + cond(m[2], m[3], m[4]); }
        out.push(or ? '(' + s + ')' : s);
      } else break;
    }
    return { text: out.join(' and '), rest: rest.trim() || bad };
  }
  function toKql(q) { return kqlOf(q).text; }

  /* ---------- График: линии, столбцы, накопление ----------
     o: xs, series [{name, values, color, unit}], unit, type, xLabel, yLabel, thresholds, annotations, stack,
        height, states [{name, color}] по точкам, notify (номер точки или список), tipExtra(i), sync (общий для дашборда), legend,
        max (верх оси не ниже), min (ось начинается не с нуля: только для линий, где важна малая разница), xEvery (подписывать каждую N-ю точку), series[].dash (пунктир без заливки),
        focus (подписи главных столбцов, остальные бледнеют), tones (цвет каждого столбца)
     Названия линий стоят у их концов, события подписаны на самом графике: глазу не нужно бегать в легенду.
     Если места мало (телефон, длинные названия), вместо этого появляются легенда и список под графиком.
     Сетка и линии перерисовываются только при смене размера, масштаба или данных; перекрестие живёт в своём слое. */
  function monotone(p) {
    if (p.length < 3) return 'M' + p.map(function (q) { return q[0].toFixed(1) + ',' + q[1].toFixed(1); }).join('L');
    var n = p.length, d = [], m = [], i;
    for (i = 0; i < n - 1; i++) d.push((p[i + 1][1] - p[i][1]) / ((p[i + 1][0] - p[i][0]) || 1));
    m.push(d[0]);
    for (i = 1; i < n - 1; i++) {
      var a = p[i][0] - p[i - 1][0], b = p[i + 1][0] - p[i][0];
      m.push(d[i - 1] * d[i] <= 0 ? 0 : 3 * (a + b) / ((2 * b + a) / d[i - 1] + (b + 2 * a) / d[i]));
    }
    m.push(d[n - 2]);
    var s = 'M' + p[0][0].toFixed(1) + ',' + p[0][1].toFixed(1);
    for (i = 0; i < n - 1; i++) {
      var w = (p[i + 1][0] - p[i][0]) / 3;
      s += 'C' + (p[i][0] + w).toFixed(1) + ',' + (p[i][1] + m[i] * w).toFixed(1) + ' ' + (p[i + 1][0] - w).toFixed(1) + ',' + (p[i + 1][1] - m[i + 1] * w).toFixed(1) + ' ' + p[i + 1][0].toFixed(1) + ',' + p[i + 1][1].toFixed(1);
    }
    return s;
  }
  function stairs(p) { return p.map(function (q, k) { return (k ? 'H' + q[0].toFixed(1) + 'V' : 'M' + q[0].toFixed(1) + ',') + q[1].toFixed(1); }).join(''); }
  function timeseries(el, o, tip) {
    var xs = o.xs.map(String), S = o.series, n = xs.length, bar = o.type === 'bar', id = 'ui' + (++seq);
    var numeric = !bar && n > 1 && xs.every(function (x) { return x.trim() !== '' && Number.isFinite(Number(x)); });
    var xv = numeric ? xs.map(Number) : xs.map(function (_, i) { return i; });
    if (numeric && Math.min.apply(null, xv) === Math.max.apply(null, xv)) { numeric = false; xv = xs.map(function (_, i) { return i; }); }
    var time = xs.every(function (x) { return /^\d{1,3}:\d{2}/.test(x); }), band = bar || (!numeric && !time);
    var full = band ? [-0.5, n - 0.5] : [Math.min.apply(null, xv), Math.max.apply(null, xv)];
    if (full[0] === full[1]) full = [full[0] - 0.5, full[1] + 0.5];
    var units = S.map(function (s) { return s.unit != null ? s.unit : o.unit || ''; });
    var named = o.legend !== false, solo = named && S.length === 1 && S[0].name !== o.title ? S[0].name : '';
    // подпись оси и имя ряда говорят об одном: оставляем более полную
    if (solo && o.yLabel && o.yLabel !== solo) solo = o.title ? o.yLabel : o.yLabel.toLowerCase().split(/[\s,]+/).some(function (w) { return w.length > 2 && solo.toLowerCase().indexOf(w.slice(0, 5)) >= 0; }) ? (solo.length > o.yLabel.length ? solo : o.yLabel) : o.yLabel + ': ' + solo;
    // data-onoff у up, probe_success: только 0 и 1. Рисуем ступенькой и подписываем словами, плавный спуск через 0,5 врёт.
    var onoff = o.onoff && !bar && !o.stack && n > 2 && S.every(function (s) { return s.values.every(function (y) { return y == null || y === 0 || y === 1; }); }) && S.some(function (s) { return s.values.indexOf(1) >= 0; });
    var lg = null, an = null, main = [].concat(o.focus || []).map(String);
    var oneUnit = units.every(function (u) { return u === units[0]; }), tickUnit = oneUnit && units[0].trim().length <= 3 ? units[0] : '';
    var hidden = S.map(function () { return false; }), focus = -1, sel = null, grow = 1, stop = null, settle = null, range = full.slice(), view = null, g = {}, strip = o.states ? 50 : 0;
    var box = h('div', 'ui-plot'), svg = node('svg', { class: 'ui-svg', role: 'img', 'aria-label': o.title || 'График', tabindex: '0' }); box.appendChild(svg); el.appendChild(box);
    var over = node('g'), cur = S.map(function (s) { return s.values.slice(); });
    var reset = button('ui-reset', 'Весь период', function () { zoom(full.slice()); }); reset.hidden = true; box.appendChild(reset);

    function shown() { return S.map(function (_, j) { return j; }).filter(function (j) { return !hidden[j]; }); }
    function sums() {
      var out = [], run = xs.map(function () { return 0; });
      shown().forEach(function (j) { run = run.map(function (t, i) { return t + (cur[j][i] || 0); }); out[j] = run.slice(); });
      return out;
    }
    function inside(i) { return xv[i] >= range[0] - 1e-9 && xv[i] <= range[1] + 1e-9; }
    function target() {
      var all = [0], src = o.stack ? sums() : cur;
      shown().forEach(function (j) { src[j].forEach(function (x, i) { if (x != null && inside(i)) all.push(x); }); });
      (o.thresholds || []).forEach(function (t) { all.push(t.value); });
      if (o.max) all.push(o.max);
      if (onoff) return { x0: range[0], x1: range[1], lo: 0, hi: 1, ticks: [0, 1] };
      var sc = L.scale(Math.max.apply(null, all) || 1), low = Math.min.apply(null, all), ticks = sc.ticks;
      var hi = sc.max, step;
      if (isNum(o.min) || low < 0) {
        if (isNum(o.min)) { low = o.min; hi = Math.max.apply(null, all); }
        step = L.scale(hi - low).ticks[1]; low = Math.floor(low / step + 1e-9) * step; hi = Math.ceil(hi / step - 1e-9) * step;
        ticks = []; for (var v = low; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(6));
      }
      return { x0: range[0], x1: range[1], lo: low, hi: hi, ticks: ticks };
    }
    function go(ms) {
      if (stop) stop(); if (settle) settle();  // данные, которые ещё перетекали, встают на место
      var a = view, b = target();
      if (!a || !ms) { view = b; draw(); return; }
      stop = tween(ms, function (k) { view = { x0: L.lerp(a.x0, b.x0, k), x1: L.lerp(a.x1, b.x1, k), lo: L.lerp(a.lo, b.lo, k), hi: L.lerp(a.hi, b.hi, k), ticks: b.ticks }; draw(); });
    }
    function zoom(r) { range = r; reset.hidden = r[0] === full[0] && r[1] === full[1]; go(320); }

    function draw() {
      var width = Math.max(200, Math.round(box.clientWidth || 640)), narrow = width < 420, H = (o.height || (narrow ? 220 : 260)), i;
      svg.replaceChildren();
      function add(p, tag, a, text) { var e = node(tag, a, text); p.appendChild(e); return e; }
      var labels = view.ticks.map(function (t) { return onoff ? (t ? '1 работает' : '0 не отвечает') : fv(t, tickUnit); });
      var yText = [solo && textW(solo) < width - 20 ? solo : o.yLabel, tickUnit || !oneUnit ? '' : units[0]].filter(Boolean).filter(function (t, k, a) { return a.indexOf(t) === k; }).join(', ');
      var left = Math.max.apply(null, labels.map(function (s) { return textW(s); })) + 16, right = width - 12, top = yText ? 26 : bar ? 22 : 12;
      // названия линий у правого края
      var room = Math.max.apply(null, S.map(function (s) { return textW(s.name, 12.5); })) + 16, ends = named && !bar && !o.states && S.length > 1 && S.length <= 5 && !hidden.some(Boolean) && width >= 480 && room <= width * 0.27;
      if (ends) right = width - room;
      if (lg) lg.hidden = ends;
      // события: короткая подпись над своей чертой, соседние встают строкой ниже
      var rowsUsed = [], notes = (o.annotations || []).map(function (a) {
        var k = xs.indexOf(String(a.at)); if (k < 0 || !inside(k)) return null;
        var px = left + (xv[k] - view.x0) / (view.x1 - view.x0) * (right - left), w = textW(a.text, 12.5), end = px + w + 6 > width, r = 0, a0 = end ? px - w - 6 : px, a1 = end ? px + 6 : px + w + 6;
        if (a0 < 0) return { bad: true };
        while (rowsUsed[r] && rowsUsed[r].some(function (q) { return a0 < q[1] + 6 && a1 > q[0] - 6; })) r++;
        (rowsUsed[r] = rowsUsed[r] || []).push([a0, a1]); return { x: px, row: r, end: end, text: a.text };
      }).filter(Boolean), noted = notes.length && !notes.some(function (q) { return q.bad; }), noteTop = top;
      if (an) an.hidden = !!noted;
      if (noted) top += rowsUsed.length * 16 + 2;
      var step = (right - left) / n, wrapped = band ? xs.map(function (x) { return wrapText(x, step - 8); }) : null;
      var tooWide = band && xs.some(function (x) { return x.split(/\s+/).some(function (w) { return textW(w) > step - 4; }); });
      if (bar && n <= 14 && (tooWide || wrapped.some(function (w) { return w.length > 3; }))) return horizontal(width, add);
      var rows = band && !tooWide ? Math.min(4, Math.max.apply(null, wrapped.map(function (w) { return w.length; }))) : 1;
      var bottom = H - 12 - rows * 15, total = H + strip + (o.xLabel ? 18 : 0);
      svg.setAttribute('viewBox', '0 0 ' + width + ' ' + total); svg.setAttribute('width', width); svg.setAttribute('height', total);
      function X(x) { return left + (x - view.x0) / (view.x1 - view.x0) * (right - left); }
      function Y(y) { return bottom - (y - view.lo) / (view.hi - view.lo) * (bottom - top); }
      g = { X: X, Y: Y, left: left, right: right, top: top, bottom: bottom, width: width, ends: ends, notes: noted };
      var defs = add(svg, 'defs', {}), cp = add(defs, 'clipPath', { id: id });
      add(cp, 'rect', { x: left - 1, y: 0, width: Math.max(0, (right - left + 8) * (bar ? 1 : grow)), height: total });
      view.ticks.forEach(function (t, k) {
        if (Y(t) < top - 1 || Y(t) > bottom + 1) return;
        add(svg, 'line', { x1: left, x2: right, y1: Y(t), y2: Y(t), class: 'g' }); add(svg, 'text', { x: left - 8, y: Y(t) + 4, 'text-anchor': 'end' }, labels[k]);
      });
      if (yText) add(svg, 'text', { x: 4, y: 13 }, yText);
      // подписи времени через равный шаг, а не «сколько влезло»
      var wide = band ? 0 : Math.max.apply(null, xs.map(function (x) { return textW(x); })), even = !band && n > 2 && xv.every(function (x, k) { return !k || Math.abs(x - xv[k - 1] - (xv[1] - xv[0])) < 1e-6; });
      var every = even ? Math.ceil((wide + 12 + Math.max(0, wide / 2 - 6)) / Math.max(1, Math.abs(X(xv[1]) - X(xv[0])))) : 1, lastX = -1e9;
      xs.forEach(function (x, k) {
        var px = X(xv[k]); if (px < left - 2 || px > right + 2 || (o.xEvery && reset.hidden ? k % o.xEvery : k % every)) return;
        if (band && !tooWide) { wrapped[k].slice(0, 4).forEach(function (w, r) { add(svg, 'text', { x: px, y: bottom + 17 + r * 15, 'text-anchor': 'middle' }, w); }); return; }
        var w = textW(x), at = Math.max(left - 6 + w / 2, Math.min(right + 8 - w / 2, px)); if (at - w / 2 < lastX + 12) return; lastX = at + w / 2;
        if (!band) add(svg, 'line', { x1: px, x2: px, y1: top, y2: bottom, class: 'g v' });
        add(svg, 'text', { x: at, y: bottom + 17, 'text-anchor': 'middle' }, x);
      });
      if (o.xLabel) add(svg, 'text', { x: (left + right) / 2, y: total - 4, 'text-anchor': 'middle' }, o.xLabel);
      (o.thresholds || []).forEach(function (t) {
        var c = 'c-' + colorOf(t.color, 4);
        add(svg, 'rect', { x: left, y: top, width: right - left, height: Math.max(0, Y(t.value) - top), class: 'zone ' + c });
      });
      var plot = add(svg, 'g', { 'clip-path': 'url(#' + id + ')' }), vis = shown(), cum = o.stack ? sums() : null;
      function cls(j, base, q) { return base + ' c-' + (q != null && o.tones ? o.tones[q] : S[j].color) + (q != null && main.length && main.indexOf(xs[q]) < 0 ? ' rest' : '') + (S[j].dash ? ' dash' : '') + (focus >= 0 && focus !== j ? ' dim' : ''); }
      if (bar) {
        var bw = step * 0.72 / (cum ? 1 : vis.length || 1), zero = Y(Math.max(0, view.lo));
        vis.forEach(function (j, k) {
          var below = cum && k ? cum[vis[k - 1]] : null;
          cur[j].forEach(function (y, q) {
            if (y == null) return;
            var y1 = Y(below ? below[q] : 0), y2 = Y(cum ? cum[j][q] : y), x0 = X(q) - step * 0.36 + (cum ? 0 : k * bw);
            var a = zero + (Math.min(y1, y2) - zero) * grow, hh = Math.max(1, Math.abs(y2 - y1) * grow), w = Math.min(bw - 2, 84), shift = (bw - w) / 2;
            add(plot, 'rect', { x: x0 + shift, y: a, width: Math.max(1, w), height: hh, rx: Math.min(3, w / 4), class: cls(j, 'col', q) });
            var label = fv(y, units[j].length > 3 ? '' : units[j]);
            if (!cum && textW(label) < bw + 6 && y >= 0) add(plot, 'text', { x: x0 + bw / 2, y: a - 6, 'text-anchor': 'middle', class: 'val', opacity: grow > 0.9 ? 1 : 0 }, label);
          });
        });
      } else {
        (cum ? vis.slice().reverse() : vis).forEach(function (j) {
          var src = cum ? cum[j] : cur[j], below = cum && vis.indexOf(j) ? cum[vis[vis.indexOf(j) - 1]] : null, seg = [], gid = id + 'f' + j;
          var gr = add(defs, 'linearGradient', { id: gid, x1: 0, x2: 0, y1: top, y2: bottom, gradientUnits: 'userSpaceOnUse', class: 'c-' + S[j].color });
          var strong = cum ? 0.55 : vis.length === 1 ? 0.34 : vis.length === 2 ? 0.16 : 0.07;
          add(gr, 'stop', { offset: 0, 'stop-color': 'currentColor', 'stop-opacity': strong }); add(gr, 'stop', { offset: 1, 'stop-color': 'currentColor', 'stop-opacity': cum ? 0.3 : 0.02 });
          function flush() {
            if (!seg.length) return;
            var p = seg.map(function (k) { return [X(xv[k]), Y(src[k])]; }), d = onoff ? stairs(p) : monotone(p);
            if (p.length > 1) {
              var back = below ? 'L' + monotone(seg.slice().reverse().map(function (k) { return [X(xv[k]), Y(below[k])]; })).slice(1) : 'L' + p[p.length - 1][0] + ',' + Y(Math.max(0, view.lo)) + 'L' + p[0][0] + ',' + Y(Math.max(0, view.lo));
              if (!S[j].dash) add(plot, 'path', { d: d + back + 'Z', fill: 'url(#' + gid + ')', class: focus >= 0 && focus !== j ? 'dim' : '' });
              add(plot, 'path', { d: d, class: cls(j, 'ln') });
            }
            if (p.length === 1 || (n <= 12 && !o.noPoints)) p.forEach(function (q) { add(plot, 'circle', { cx: q[0], cy: q[1], r: 3, class: cls(j, 'pt') }); });
            seg = [];
          }
          src.forEach(function (y, k) { if (cur[j][k] == null) flush(); else seg.push(k); }); flush();
        });
        if (!cum && !onoff) flats(vis, plot, add);
      }
      (o.thresholds || []).forEach(function (t) {
        var c = 'c-' + colorOf(t.color, 4);
        add(svg, 'line', { x1: left, x2: right, y1: Y(t.value), y2: Y(t.value), class: 'thr ' + c });
        add(svg, 'text', { x: right - 4, y: Y(t.value) + (noted && Y(t.value) - top < 14 ? 15 : -6), 'text-anchor': 'end', class: 'halo ' + c }, thrText(t));
      });
      (o.annotations || []).forEach(function (a) {
        var k = xs.indexOf(String(a.at)); if (k < 0 || !inside(k)) return; var px = X(xv[k]);
        add(plot, 'line', { x1: px, x2: px, y1: top, y2: bottom, class: 'ann' }); add(plot, 'path', { d: 'M' + (px - 5) + ',' + bottom + 'h10l-5,-8z', class: 'flag' });
      });
      if (noted) notes.forEach(function (q) {
        add(plot, 'line', { x1: q.x, x2: q.x, y1: noteTop + q.row * 16 + 4, y2: top, class: 'ann' });
        add(svg, 'text', { x: q.x + (q.end ? -5 : 5), y: noteTop + q.row * 16 + 10, 'text-anchor': q.end ? 'end' : 'start', class: 'note' }, q.text);
      });
      if (ends) {
        var names = vis.map(function (j) {
          var src = cum ? cum[j] : cur[j], k = src.length - 1; while (k > 0 && (cur[j][k] == null || !inside(k))) k--;
          var under = cum && vis.indexOf(j) ? cum[vis[vis.indexOf(j) - 1]][k] : null;
          return { j: j, y: under == null ? Y(src[k] || 0) : (Y(src[k]) + Y(under)) / 2 };
        }).sort(function (a, b) { return a.y - b.y; });
        names.forEach(function (q, k) { if (k) q.y = Math.max(q.y, names[k - 1].y + 16); });
        for (i = names.length - 1; i >= 0; i--) names[i].y = Math.min(names[i].y, i === names.length - 1 ? bottom : names[i + 1].y - 16);
        names.forEach(function (q) {
          // нажатие на название скрывает линию, вернуть её можно в легенде, она появится под графиком
          var t = add(svg, 'text', { x: right + 8, y: q.y + 4, class: cls(q.j, 'end'), role: 'button', tabindex: 0, 'aria-label': 'Скрыть ' + S[q.j].name }, S[q.j].name);
          function hide(e) { e.preventDefault(); e.stopPropagation(); lg.children[q.j].click(); if (e.type === 'keydown') lg.children[q.j].focus(); }
          t.addEventListener('pointerdown', function (e) { e.stopPropagation(); }); t.addEventListener('click', hide); t.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') hide(e); });
        });
      }
      if (o.states) {
        var sy = bottom + 28, half = n > 1 ? (X(1) - X(0)) / 2 : 0; i = 0;
        while (i < n) {
          var e = i; while (e + 1 < n && o.states[e + 1].name === o.states[i].name) e++;
          var a0 = Math.max(left, X(i) - (i ? half : 0)), a1 = Math.min(right, X(e) + (e < n - 1 ? half : 0)), st = o.states[i];
          if (a1 > a0) { add(plot, 'rect', { x: a0, y: sy, width: a1 - a0 - 1, height: 22, rx: 2, class: 'state c-' + st.color }); if (a1 - a0 > textW(st.name) + 8) add(plot, 'text', { x: (a0 + a1) / 2, y: sy + 15, 'text-anchor': 'middle', class: 'state-t' + (st.color === 'gray' ? ' gray' : '') }, st.name); }
          i = e + 1;
        }
        var said = -1e9;
        [].concat(o.notify == null ? [] : o.notify).forEach(function (at) {
          var nx = X(at), end = nx > right - 170;
          add(plot, 'line', { x1: nx, x2: nx, y1: top, y2: sy + 24, class: 'ann' });
          if (nx - said < (narrow ? 90 : 170)) return; said = nx;  // соседние подписи не накладываются
          add(plot, 'text', { x: nx + (end ? -6 : 6), y: sy + 38, 'text-anchor': end ? 'end' : 'start', class: 'note' }, narrow ? 'уведомление' : 'Alertmanager: уведомление');
        });
      }
      svg.appendChild(over); mark();
    }
    // Ровная линия у самой оси похожа на сломанный график: пишем на ней число, чтобы было видно, что это ответ.
    function flats(vis, plot, add) {
      var P = vis.map(function (j) { return cur[j].map(function (y, k) { return y == null || !inside(k) ? null : [g.X(xv[k]), g.Y(y), y]; }).filter(Boolean); }), taken = (o.thresholds || []).map(function (t) { var y = g.Y(t.value); return [g.right - 8 - textW(thrText(t), 13), g.right, g.notes && y - g.top < 14 ? y + 15 : y - 6]; });
      vis.forEach(function (j, q) {
        var p = P[q], ys = p.map(function (a) { return a[2]; }); if (n < 4 || p.length < 3 || p[p.length - 1][0] - p[0][0] < (g.right - g.left) * 0.5) return;
        var lo = Math.min.apply(null, ys), hi = Math.max.apply(null, ys); if (g.Y(lo) - g.Y(hi) > 7) return;
        var mean = ys.reduce(function (a, b) { return a + b; }, 0) / ys.length, same = fv(lo, units[j]) === fv(hi, units[j]), about = +mean.toPrecision(2);
        if (about < lo || about > hi) about = +mean.toPrecision(4);
        var text = (S.length > 1 && !g.ends ? S[j].name + ': ' : '') + (same ? '' : '≈ ') + fv(same ? lo : about, units[j]), w = textW(text, 13), y0 = g.Y(mean), best = null;
        if (w > (g.right - g.left) * 0.8) return;
        // место, где подпись дальше всего от остальных линий
        [0.03, 0.25, 0.5, 0.75, 0.97].forEach(function (k) {
          var x = g.left + 6 + k * (g.right - g.left - w - 12);
          [y0 - 7, y0 + 16, y0 - 23, y0 - 39].forEach(function (y, r) {
            if (y < g.top + 10 || y > g.bottom - 3) return;
            var room = 40; P.forEach(function (o, i) { if (i !== q) o.forEach(function (a, m) { var b = o[m + 1] || a; if (Math.max(a[0], b[0]) >= x - 4 && Math.min(a[0], b[0]) <= x + w + 4) room = Math.min(room, Math.max(0, y - 11 - Math.max(a[1], b[1]), Math.min(a[1], b[1]) - y - 3)); }); });
            taken.forEach(function (t) { if (x < t[1] + 6 && x + w > t[0] - 6 && Math.abs(y - t[2]) < 15) room = -60; });
            if (g.ends && r > 1) return; // без имени число понятно только вплотную к своей линии
            var score = Math.min(room, 14) - r * 3 - (g.ends ? 1 - k : k); if (!best || score > best.score) best = { score: score, x: x, y: y };
          });
        });
        if (!best || best.score < (g.ends ? 3 : -15)) return; taken.push([best.x, best.x + w, best.y]);
        add(plot, 'text', { x: best.x, y: best.y, class: 'flat halo c-' + S[j].color }, text);
      });
    }
    // Длинные подписи категорий: столбцы ложатся набок, подпись над ними.
    function horizontal(width, add) {
      var vis = shown(), cum = o.stack ? sums() : null, last = vis[vis.length - 1], thr = o.thresholds || [], rowH = 24 + (cum ? 1 : vis.length) * 22, H = n * rowH + 8 + (thr.length ? 18 : 0), max = Math.max(view.hi, -view.lo), valueW = 0;
      function label(j, i) { return cum ? fv(cum[last][i], o.unit) : fv(cur[j][i], units[j]); }
      vis.forEach(function (j) { xs.forEach(function (_, i) { valueW = Math.max(valueW, textW(label(j, i))); }); });
      var room = Math.max(60, width - valueW - 22);
      svg.setAttribute('viewBox', '0 0 ' + width + ' ' + H); svg.setAttribute('width', width); svg.setAttribute('height', H);
      xs.forEach(function (x, i) {
        add(svg, 'text', { x: 2, y: i * rowH + 16, class: 'cat' }, x);
        vis.forEach(function (j, k) {
          var y = cur[j][i], len = y == null ? 0 : Math.max(2, Math.abs(y) / max * room * grow), at = i * rowH + 23 + (cum ? 0 : k * 22), from = cum && k ? cum[vis[k - 1]][i] / max * room * grow : 0;
          if (!cum || !k) add(svg, 'rect', { x: 2, y: at, width: room, height: 16, rx: 3, class: 'track' });
          add(svg, 'rect', { x: 2 + from, y: at, width: len, height: 16, rx: cum ? 0 : 3, class: 'col c-' + (o.tones ? o.tones[i] : S[j].color) + (main.length && main.indexOf(x) < 0 ? ' rest' : '') + (focus >= 0 && focus !== j ? ' dim' : '') });
          if (!cum || j === last) add(svg, 'text', { x: room + 10, y: at + 12, class: 'val' }, label(j, i));
        });
      });
      thr.forEach(function (t) {
        var c = 'c-' + colorOf(t.color, 4), px = 2 + Math.abs(t.value) / max * room;
        add(svg, 'line', { x1: px, x2: px, y1: 20, y2: H - 20, class: 'thr ' + c }); add(svg, 'text', { x: px, y: H - 6, 'text-anchor': px > room / 2 ? 'end' : 'start', class: 'halo ' + c }, thrText(t));
      });
      g = { flat: true, rowH: rowH, width: width }; svg.appendChild(over); over.replaceChildren();
    }
    function thrText(t) { return /\d/.test(t.label || '') ? t.label : (t.label ? t.label + ' ' : '') + fv(t.value, o.unit); }
    function mark() {
      over.replaceChildren(); if (sel === null || g.flat || !inside(sel)) return;
      var px = g.X(xv[sel]), cum = o.stack ? sums() : null;
      function add(tag, a) { over.appendChild(node(tag, a)); }
      if (bar) { var s = (g.right - g.left) / n; add('rect', { x: px - s / 2, y: g.top, width: s, height: g.bottom - g.top, class: 'hoverband' }); return; }
      add('line', { x1: px, x2: px, y1: g.top, y2: g.bottom, class: 'cross' });
      shown().forEach(function (j) { var y = cum ? cum[j][sel] : cur[j][sel]; if (y != null) add('circle', { cx: px, cy: g.Y(y), r: 4.5, class: 'pt hot c-' + S[j].color }); });
    }
    function tipHtml(i) {
      var t = '<b>' + esc((o.xLabel && !time ? o.xLabel + ': ' : '') + xs[i]) + '</b><span class="ui-tip-rows">';
      shown().forEach(function (j) { t += '<span class="c-' + S[j].color + '"><i></i>' + esc(S[j].name) + '</span><b>' + esc(fv(cur[j][i], units[j])) + '</b>'; });
      if (o.stack && shown().length > 1) t += '<span><i></i>Всего</span><b>' + esc(fv(shown().reduce(function (a, j) { return a + (cur[j][i] || 0); }, 0), o.unit)) + '</b>';
      t += '</span>';
      (o.annotations || []).forEach(function (a) { if (String(a.at) === xs[i]) t += '<span class="ui-tip-ann">&#9650; ' + esc(a.text) + '</span>'; });
      return t + (o.states ? '<span class="ui-tip-ann">состояние: <b>' + o.states[i].name + '</b></span>' : '') + (o.tipExtra ? o.tipExtra(i) : '');
    }
    function local(e) { var r = svg.getBoundingClientRect(); return { x: (e.clientX - r.left) * g.width / r.width, y: e.clientY - r.top }; }
    // пока линия рисуется, показываем только то, что уже видно
    function drawn(i) { return bar || (g.X(xv[i]) - g.left) / (g.right - g.left) <= grow + 0.002; }
    function nearest(q) {
      if (g.flat) return Math.max(0, Math.min(n - 1, Math.floor(q.y / g.rowH)));
      var best = null; xv.forEach(function (x, i) { if (inside(i) && drawn(i) && (best === null || Math.abs(g.X(x) - q.x) < Math.abs(g.X(xv[best]) - q.x))) best = i; }); return best;
    }
    function select(i, silent) { sel = i; mark(); if (!silent && o.sync) o.sync.forEach(function (f) { if (f !== select) f(i, true); }); }
    if (o.sync) o.sync.push(select);
    var drag = null;
    svg.addEventListener('pointermove', function (e) {
      var q = local(e), i = nearest(q); if (i === null) return leave(); if (i !== sel) select(i);
      tip.show(tipHtml(i), e.clientX, e.clientY);
      if (drag !== null && Math.abs(q.x - drag) > 8) over.appendChild(node('rect', { x: Math.min(drag, q.x), y: g.top, width: Math.abs(q.x - drag), height: g.bottom - g.top, class: 'brush' }));
      if (drag !== null) over.querySelectorAll('.brush').forEach(function (b, k, all) { if (k < all.length - 1) b.remove(); });
    });
    svg.addEventListener('pointerdown', function (e) {
      var q = local(e), i = nearest(q); if (i !== null) { select(i); tip.show(tipHtml(i), e.clientX, e.clientY); }
      if (e.pointerType === 'mouse' && !band && !o.states && n >= 6 && e.button === 0) { e.preventDefault(); drag = q.x; svg.setPointerCapture(e.pointerId); }
    });
    svg.addEventListener('pointerup', function (e) {
      if (drag === null) return; var a = Math.min(drag, local(e).x), b = Math.max(drag, local(e).x); drag = null; mark(); if (b - a < 12) return;
      var hit = xv.filter(function (x) { return g.X(x) >= a - 2 && g.X(x) <= b + 2; }); if (hit.length > 2) zoom([Math.min.apply(null, hit), Math.max.apply(null, hit)]);
    });
    svg.addEventListener('pointercancel', function () { drag = null; });
    svg.addEventListener('dblclick', function () { if (!reset.hidden) zoom(full.slice()); });
    function leave() { if (drag !== null) return; select(null); tip.hide(); }
    away(svg, leave); svg.addEventListener('blur', leave);
    svg.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; e.preventDefault(); e.stopPropagation();
      var ok = xv.map(function (_, i) { return i; }).filter(function (i) { return g.flat || (inside(i) && drawn(i)); }), at = ok.indexOf(sel); if (!ok.length) return; var i = ok[at < 0 ? 0 : Math.max(0, Math.min(ok.length - 1, at + (e.key === 'ArrowRight' ? 1 : -1)))];
      select(i); var r = svg.getBoundingClientRect(); tip.show(tipHtml(i), r.left + (g.flat ? 40 : g.X(xv[i]) * r.width / g.width), r.top + (g.flat ? i * g.rowH : 40));
    });
    if (named && S.length > 1) {
      lg = h('div', 'ui-legend');
      S.forEach(function (s, j) {
        var b = button('c-' + s.color, undefined, function () {
          if (!hidden[j] && shown().length === 1) return; hidden[j] = !hidden[j]; if (hidden[j]) focus = -1; b.setAttribute('aria-pressed', !hidden[j]); go(260);
        }); b.title = 'Нажми, чтобы скрыть или показать';
        put(b, h('i'), h('span', '', s.name)); b.setAttribute('aria-pressed', 'true');
        var vals = s.values.filter(isNum); if (time && vals.length && !o.states) b.appendChild(h('small', '', 'max ' + fv(Math.max.apply(null, vals), units[j]) + ', last ' + fv(vals[vals.length - 1], units[j])));
        b.addEventListener('pointerenter', function (e) { if (e.pointerType === 'touch') return; focus = hidden[j] ? -1 : j; draw(); }); b.addEventListener('pointerleave', function () { focus = -1; draw(); });
        lg.appendChild(b);
      });
      el.appendChild(lg);
    }
    if ((o.annotations || []).length) { an = h('div', 'ui-anns'); o.annotations.forEach(function (a) { an.appendChild(h('span', '', a.at + ' ' + a.text)); }); el.appendChild(an); }
    view = target(); draw();
    var lastW = box.clientWidth; new ResizeObserver(function () { if (box.clientWidth && box.clientWidth !== lastW) { lastW = box.clientWidth; draw(); } }).observe(box);
    function reveal(k) { grow = k; if (bar || g.flat) draw(); else { var r = svg.querySelector('clipPath rect'); if (r) r.setAttribute('width', Math.max(0, (g.right - g.left + 8) * k)); } }
    if (o.reveal !== false && !reduced()) { reveal(0); once(box, function () { tween(bar ? 700 : 1100, reveal); }); }
    return {
      reveal: reveal, zoomable: !band && !o.states && n >= 6,
      // Новые значения той же длины: линии плавно перетекают из старых.
      setValues: function (next, ms) {
        if (stop) stop(); settle = null;
        var from = cur.map(function (a) { return a.slice(); }), a = view; S.forEach(function (s, j) { s.values = next[j]; cur[j] = next[j].slice(); });
        var b = target(); if (ms === 0) { view = b; draw(); return; }
        settle = function () { cur = next.map(function (row) { return row.slice(); }); settle = null; };
        stop = tween(ms || 450, function (k) {
          cur = next.map(function (row, j) { return row.map(function (y, i) { return y == null || from[j][i] == null ? y : L.lerp(from[j][i], y, k); }); });
          view = { x0: b.x0, x1: b.x1, lo: L.lerp(a.lo, b.lo, k), hi: L.lerp(a.hi, b.hi, k), ticks: b.ticks }; draw();
        }, function () { settle = null; });
      }
    };
  }
  function checkSeries(series, xs) {
    need(Array.isArray(series) && series.length && series.length <= 8 && series.every(function (s) {
      return s && typeof s.name === 'string' && Array.isArray(s.values) && s.values.length === xs.length && s.values.every(function (n) { return n === null || isNum(n); });
    }), 'data-series: [{"name": "...", "values": [...]}], длина values равна длине data-x, числа или null.');
  }
  function dataTable(xs, series, unit, head) {
    var d = h('details', 'ui-det'), t = h('table'), tr = h('tr'), tb = h('tbody');
    tr.appendChild(h('th', '', head || 'Время')); series.forEach(function (s) { tr.appendChild(h('th', '', s.name)); });
    xs.forEach(function (x, i) { var r = h('tr'); r.appendChild(h('th', '', x)); series.forEach(function (s) { r.appendChild(h('td', '', fv(s.values[i], s.unit != null ? s.unit : unit))); }); tb.appendChild(r); });
    return put(d, h('summary', '', 'Данные таблицей'), put(h('div', 'ui-scroll'), put(t, put(h('thead'), tr), tb)));
  }
  // Источник видно по запросу; два запроса через « и » могут идти в разные системы.
  function sourceOf(query) {
    var kinds = query.split(' и ').map(function (q) { return !/__name__/.test(q) && /^\s*\{|\(\s*\{|count_over_time|\|\s*(?:json|unwrap)|\|[=~]/.test(q) ? 'Loki' : 'Prometheus'; });
    return kinds.every(function (k) { return k === kinds[0]; }) ? kinds[0] : 'Mixed';
  }
  function panelHead(title, query, source) { var p = h('div', 'ui-panel'); if (title) p.appendChild(h('h4', 'ui-title', title)); if (query) p.appendChild(queryRow(query, source || sourceOf(query))); return p; }

  function panel(host, palette, bare) {
    var d = host.dataset, xs = array(d.x, 'data-x').map(String), series = json(d.series, null); checkSeries(series, xs);
    need(!d.type || ['line', 'bar'].indexOf(d.type) >= 0, 'data-type: line или bar.');
    series = series.map(function (s, i) { return { name: s.name, values: s.values, unit: s.unit, color: colorOf(s.color, i, palette) }; });
    var unit = d.unit || '', thr = json(d.thresholds, []) || [], ann = json(d.annotations, []) || [], v = begin(host, 'График', { app: 'grafana', bare: bare, crumbs: ['Dashboards'], time: /^\d{1,2}:\d{2}$/.test(xs[0]) && xs.length > 2 && !d.type ? xs[0] + ' – ' + xs[xs.length - 1] : '' });
    var p = panelHead(d.title, d.query), bar = d.type === 'bar', focus = d.focus ? json(d.focus, null) || d.focus.split('|') : null, ts; v.ui.body.appendChild(p);
    need(!focus || [].concat(focus).every(function (x) { return xs.indexOf(String(x)) >= 0; }), 'data-focus: подпись из data-x, несколько через |.');
    // Разные единицы не делят одну ось: каждой свой график, время общее. data-split="x": отдельный график на каждый показатель из data-x.
    var units = series.map(function (s) { var m = /, ([^,()]{1,14})$/.exec(s.name); return (s.unit || (m && m[1]) || unit).trim().replace(/^%.*/, '%'); });
    var kinds = units.filter(function (u, i) { return units.indexOf(u) === i; }), split = d.split === 'x' && bar;
    if (split || kinds.length > 1) {
      var grid = h('div', 'ui-split' + (bar ? ' cols' : '')), sync = []; p.appendChild(grid);
      (split ? xs : kinds).forEach(function (key, i) {
        var one = h('div'), set = split ? [{ name: key, color: 'blue', values: series.map(function (s) { return s.values[i]; }) }] : series.filter(function (_, j) { return units[j] === key; });
        var top = Math.max.apply(null, [].concat.apply([], set.map(function (s) { return s.values.filter(isNum); }))) || 1, last = i === kinds.length - 1;
        one.appendChild(h('h5', '', split ? key : set.length === 1 ? set[0].name : key)); grid.appendChild(one);
        ts = timeseries(one, { title: set[0].name, xs: split ? series.map(function (s) { return s.name; }) : xs, series: set, unit: '', type: d.type || 'line', height: bar ? 190 : 150, legend: set.length > 1 ? undefined : false, sync: split ? null : sync,
          tones: split ? series.map(function (s) { return s.color; }) : null, focus: split ? null : focus, xLabel: !bar && last ? d.xLabel : '', annotations: !bar && i === 0 ? ann : [],
          thresholds: split ? [] : thr.filter(function (t) { return t.value <= top * 6 && t.value >= top / 40; }) }, tipOf(v));
      });
    } else ts = timeseries(p, { title: d.title, xs: xs, series: series, unit: unit, type: d.type || 'line', xLabel: d.xLabel, yLabel: d.yLabel, thresholds: thr, annotations: ann, stack: d.stack === 'true', onoff: d.onoff === 'true', focus: focus, min: d.min ? +d.min : undefined }, tipOf(v));
    p.appendChild(dataTable(xs, series, unit, d.xLabel));
    finish(host, v, '', 'наведи на график: появятся значения всех рядов.' + (series.length > 1 ? ' Нажми на название внизу, чтобы скрыть ряд.' : '') + (ts.zoomable ? ' Мышью выдели участок, и он растянется, как в Grafana.' : ''), d.level);
  }
  W.chart = function (host) { panel(host, CHART_COLORS, true); };
  W['ui-panel'] = function (host) { panel(host, COLORS); };

  /* ---------- Stat, Gauge, Bar gauge ----------
     stats [{title, value, unit, color, sub, spark, type: stat|gauge|bar, min, max, steps: [{"value": 80, "color": "red"}]}] */
  function stats(el, list, tip) {
    need(Array.isArray(list) && list.length && list.length <= 8 && list.every(function (s) { return s && typeof s.title === 'string' && isNum(s.value); }), 'data-stats: 1–8 объектов {"title": "...", "value": число, "unit": "%", "color": "green"}.');
    var row = h('div', 'ui-stats'); el.appendChild(row);
    var cards = list.map(function (s) {
      var unit = s.unit || '', color = s.color, min = isNum(s.min) ? s.min : 0, max = isNum(s.max) ? s.max : unit === '%' ? 100 : L.niceMax(s.value);
      if (!color && s.steps) s.steps.forEach(function (q) { if (s.value >= q.value) color = q.color; });
      var c = h('div', 'ui-stat ui-stat-' + (s.type || 'stat') + (color ? ' c-' + colorOf(color, 0) : '')), p = parts(s.value, unit), val = h('div', 'ui-stat-v'), number = h('span', '', p[0]);
      c.tabIndex = 0; c.setAttribute('role', 'group'); c.setAttribute('aria-label', s.title + ': ' + fv(s.value, unit));
      put(c, h('div', 'ui-stat-t', s.title), s.sub ? h('div', 'ui-stat-s', s.sub) : null); put(val, number, p[1] ? h('small', '', p[1]) : null);
      var part = Math.max(0, Math.min(1, (s.value - min) / ((max - min) || 1))), arc = null, fill = null;
      if (s.type === 'gauge') {
        var LEN = Math.PI * 46, sv = node('svg', { viewBox: '0 0 120 70', class: 'ui-gauge', 'aria-hidden': 'true' }), D = 'M14,62A46,46 0 0 1 106,62';
        sv.appendChild(node('path', { d: D, class: 'bg' }));
        (s.steps || []).forEach(function (q) { if (q.value <= min) return; var a = Math.PI * (1 - (q.value - min) / (max - min)); sv.appendChild(node('path', { d: 'M' + (60 + 54 * Math.cos(a)) + ',' + (62 - 54 * Math.sin(a)) + 'L' + (60 + 59 * Math.cos(a)) + ',' + (62 - 59 * Math.sin(a)), class: 'tick c-' + colorOf(q.color, 0) })); });
        arc = node('path', { d: D, class: 'fg', 'stroke-dasharray': LEN, 'stroke-dashoffset': LEN * (1 - part) }); sv.appendChild(arc);
        put(c, put(h('div', 'ui-gauge-box'), sv, val));
      } else { c.appendChild(val); if (s.type === 'bar') { var tr = h('div', 'ui-meter'); fill = h('i'); fill.style.width = part * 100 + '%'; put(c, put(tr, fill)); } }
      var sp = Array.isArray(s.spark) ? s.spark.filter(isNum) : [];
      if (sp.length > 1) {
        var lo = Math.min.apply(null, sp), hi = Math.max.apply(null, sp), dd = monotone(sp.map(function (y, k) { return [k / (sp.length - 1) * 100, 28 - (y - lo) / ((hi - lo) || 1) * 24]; }));
        var sk = node('svg', { viewBox: '0 0 100 30', preserveAspectRatio: 'none', class: 'ui-spark', 'aria-hidden': 'true' });
        sk.appendChild(node('path', { d: dd + 'L100,30L0,30Z', class: 'a' })); sk.appendChild(node('path', { d: dd, class: 'l' })); c.appendChild(sk);
      }
      function show(e) {
        var r = c.getBoundingClientRect(); tip.show('<b>' + esc(s.title) + '</b><br>' + esc(fv(s.value, unit)) + (sp.length > 1 ? '<br>за период: от ' + esc(fv(Math.min.apply(null, sp), unit)) + ' до ' + esc(fv(Math.max.apply(null, sp), unit)) : ''), e.clientX || r.left + 20, e.clientY || r.top + 30);
      }
      point(c, show, tip.hide); c.addEventListener('focus', show); c.addEventListener('blur', tip.hide);
      row.appendChild(c); return { number: number, value: s.value, unit: unit, text: p[0], arc: arc, len: LEN, fill: fill, part: part };
    });
    function at(k) {
      cards.forEach(function (c) {
        c.number.textContent = k < 1 && c.unit !== 'B' ? fmt(c.value * k, (c.text.split(',')[1] || '').length) : c.text;
        if (c.arc) c.arc.setAttribute('stroke-dashoffset', c.len * (1 - c.part * k)); if (c.fill) c.fill.style.width = c.part * k * 100 + '%';
      });
    }
    if (!reduced()) { at(0); once(row, function () { tween(900, at); }); }
  }
  W['ui-stat'] = function (host) {
    var list = json(host.dataset.stats, null), v = begin(host, 'Показатели', { app: 'grafana', crumbs: ['Dashboards'].concat(host.dataset.title || []) }); stats(v.ui.body, list, tipOf(v));
    var bad = list.filter(function (s) { return s.color === 'red' || s.color === 'orange'; });
    finish(host, v, 'Каждая карточка показывает одно число «сейчас», цвет сразу говорит, всё ли хорошо.' + (bad.length ? ' Здесь тревожно: ' + bad.map(function (s) { return esc(s.title); }).join(', ') + '.' : ''), list.some(function (s) { return s.spark; }) ? 'наведи на карточку с линией: в подсказке будет разброс за период.' : '',
      bad.length ? 'danger' : '', bad.length ? 'Тревожно: ' + bad.map(function (s) { return esc(s.title); }).join(', ') : '');
  };

  /* ---------- Таблица: сортировка по клику на колонку ---------- */
  function table(el, cols, rows, o, tip) {
    o = o || {};
    function numeric(x) { return typeof x === 'number' || (typeof x === 'string' && /^-?\d+([.,]\d+)?(e[+-]?\d+)?$/i.test(x.trim())); }
    function blank(x) { return x == null || x === ''; }
    function val(x) { return typeof x === 'number' ? x : parseFloat(String(x).replace(',', '.')); }
    var num = cols.map(function (_, i) { return rows.some(function (r) { return !blank(r[i]); }) && rows.every(function (r) { return blank(r[i]) || numeric(r[i]); }); });
    var t = h('table', 'ui-tbl'), tr = h('tr'), tb = h('tbody'), sort = null;
    var trs = rows.map(function (r, ri) {
      var x = h('tr', ri === o.row ? 'hr' : ''); x.style.setProperty('--i', Math.min(ri, 14));
      cols.forEach(function (c, i) {
        var s = r[i] == null ? '' : r[i], td = h('td', (num[i] ? 'n' : '') + (i === o.col && (o.row < 0 || o.row == null || ri === o.row) ? ' hc' : ''), String(s)); x.appendChild(td);
        if (tip) ['pointermove', 'pointerdown'].forEach(function (ev) { td.addEventListener(ev, function (e) { tip.show('<b>' + esc(c) + '</b><br>' + esc(s), e.clientX, e.clientY); }); });
      });
      if (tip) away(x, tip.hide); tb.appendChild(x); return x;
    });
    cols.forEach(function (c, i) {
      var th = h('th', num[i] ? 'n' : ''), b = button('', c, function () {
        var dir = sort && sort[0] === i ? -sort[1] : num[i] ? -1 : 1; sort = [i, dir];
        tr.querySelectorAll('th').forEach(function (q) { q.removeAttribute('aria-sort'); }); th.setAttribute('aria-sort', dir > 0 ? 'ascending' : 'descending');
        rows.map(function (r, k) { return k; }).sort(function (a, z) {
          var p = rows[a][i], q = rows[z][i]; if (a === o.pin || z === o.pin) return a === o.pin ? 1 : -1;  // итог всегда внизу
          if (blank(p) || blank(q)) return blank(p) - blank(q);  // пустые в конце при любом порядке
          return dir * (num[i] ? val(p) - val(q) : String(p).localeCompare(String(q)));
        }).forEach(function (k) { tb.appendChild(trs[k]); });
      }, ''); th.appendChild(b); tr.appendChild(th);
    });
    var sc = put(h('div', 'ui-scroll'), put(t, put(h('thead'), tr), tb)); el.appendChild(sc);
    if (!reduced()) { t.classList.add('is-wait'); once(sc, function () { t.classList.remove('is-wait'); t.classList.add('is-in'); }); }
    return sc;
  }
  W['ui-table'] = function (host) {
    var d = host.dataset, cols = array(d.columns, 'data-columns').map(String), rows = array(d.rows, 'data-rows'); need(rows.every(Array.isArray), 'data-rows: список списков.');
    var hc = d.highlightCol, col = hc === undefined || hc === '' ? -1 : isNaN(Number(hc)) ? cols.indexOf(hc) : Number(hc), row = d.highlightRow === undefined || d.highlightRow === '' ? -1 : Number(d.highlightRow);
    var v = begin(host, 'Table', { app: 'grafana', crumbs: ['Explore'] }), p = panelHead(v.title, d.query); v.ui.body.appendChild(p);
    table(p, cols, rows, { col: col, row: row }, tipOf(v)); p.appendChild(h('div', 'ui-foot', (d.query ? 'Result series: ' : 'Строк: ') + rows.length));
    finish(host, v, 'Таблица показывает результат запроса как есть: одна строка на один временной ряд, значение в последней колонке.' + (col >= 0 && row >= 0 && rows[row] ? ' Выделено значение ' + esc(rows[row][col]) + '.' : ''), 'нажми на заголовок колонки, и строки отсортируются.');
  };

  /* ---------- Логи: Kibana Discover и Grafana Loki ----------
     o: lines [{ts, level, labels, line}], query (LogQL), kql, highlight, view, title */
  var LEVEL = { info: 'info', debug: 'debug', trace: 'debug', warn: 'warn', warning: 'warn', error: 'error', err: 'error', critical: 'error', fatal: 'error' };
  var LCOLOR = { error: 'red', warn: 'yellow', info: 'green', debug: 'blue', other: 'gray' }, LORDER = ['info', 'debug', 'other', 'warn', 'error'];
  var FIRST = ['msg', 'message', 'method', 'route', 'path', 'status', 'duration_ms', 'error', 'trace_id'];
  function kibanaTime(s) {
    var m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d:\d\d:\d\d(?:\.\d{1,3})?)/.exec(s); if (!m) return s;
    return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[2] - 1] + ' ' + (+m[3]) + ', ' + m[1] + ' @ ' + m[4];
  }
  function logs(v, o) {
    var lines = o.lines, hl = o.highlight || '', ui = v.ui, body = ui.body, filters = [], mode = o.view;
    need(Array.isArray(lines) && lines.length && lines.length <= 200 && lines.every(function (l) { return l && typeof l.line === 'string'; }), 'data-lines: список объектов {"ts", "level", "labels", "line"}.');
    var docs = lines.map(function (l, i) {
      var f = /^\s*\{/.test(l.line) ? json(l.line, null) : null, all = {}, t = Date.parse(String(l.ts || '').replace(' ', 'T'));
      if (f && typeof f === 'object') Object.keys(f).forEach(function (k) { if (k !== 'ts' && k !== 'timestamp') all[k] = f[k]; }); else { f = null; all.message = l.line; }
      Object.keys(l.labels || {}).forEach(function (k) { if (!(k in all)) all[k] = l.labels[k]; });
      return { i: i, ts: String(l.ts || ''), t: isFinite(t) ? t : null, level: LEVEL[String(l.level || '').toLowerCase()] || 'other', line: l.line, labels: l.labels || {}, json: f, f: all };
    });
    var timed = docs.every(function (d) { return d.t !== null; }), ts = docs.map(function (d) { return timed ? d.t : docs.length - 1 - d.i; }), t0 = Math.min.apply(null, ts), t1 = Math.max.apply(null, ts);
    if (t0 === t1) { t0 -= 30000; t1 += 30000; }
    var NB = 28, kql = o.kql || '', pair = /^"?([\w.]+)"?\s*[:=]\s*"?(.+?)"?$/.exec(hl);
    if (!kql && o.query) { var auto = kqlOf(o.query); need(!auto.rest, 'data-query: «' + auto.rest + '» не переводится в KQL, добавь data-kql.'); kql = auto.text; }
    function clock(ms) { var d = new Date(ms), p = function (n) { return (n < 10 ? '0' : '') + n; }; return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); }
    function text(x) { return typeof x === 'object' && x ? JSON.stringify(x) : String(x); }
    // в Kibana поле и значение стоят раздельно, поэтому «"status": 502» подсвечивает значение поля status
    function hit(k, s) { return !!hl && (s.indexOf(hl) >= 0 || (!!pair && k === pair[1] && s === pair[2])); }
    function mark(s, k) { return marked(s, k !== undefined && s.indexOf(hl) < 0 && hit(k, s) ? [s] : [hl]); }
    function pass(d) { return filters.every(function (f) { return (text(d.f[f.k] === undefined ? '' : d.f[f.k]) === f.v) !== f.neg; }); }
    function addFilter(k, x, neg) { x = text(x); if (!filters.some(function (f) { return f.k === k && f.v === x && f.neg === neg; })) filters.push({ k: k, v: x, neg: neg }); update(); }
    var hist, pills, count, rows, side, chips;
    function build() {
      body.replaceChildren(); ui.setApp(mode === 'loki' ? 'grafana' : 'kibana'); ui.setCrumbs(mode === 'loki' ? ['Explore'] : ['Discover']);
      var top = h('div', 'ui-search');
      if (mode === 'loki') top.appendChild(queryRow(o.query || '{}', 'Loki'));
      else {
        var q = h('div', 'ui-kql'), code = h('code'); if (kql) code.innerHTML = highlight(kql); else { code.textContent = 'Filter your data using KQL syntax'; code.className = 'ph'; }
        put(top, h('span', 'ui-chip', 'logs-*'), put(q, icon('search'), code)); if (timed) top.appendChild(put(h('span', 'ui-chip t'), icon('clock'), h('span', '', clock(t0) + ' → ' + clock(t1))));
      }
      pills = h('div', 'ui-pills'); put(body, h('h4', 'ui-title ui-logs-title', v.title), top, pills);
      var grid = h('div', 'ui-disc'), main = h('div', 'ui-disc-main'); side = mode === 'loki' ? null : h('div', 'ui-fields');
      var head = h('div', 'ui-hits'); count = h('b'); chips = h('span', 'ui-lv'); put(head, count, chips);
      hist = h('div', 'ui-hist'); for (var b = 0; b < NB; b++) hist.appendChild(h('span'));
      point(hist, function (e) { var c = e.target.closest('.ui-hist > span'); if (!c) return v.hideTip(); v.showTip(c.dataset.tip, e.clientX, e.clientY); }, v.hideTip);
      var axis = h('div', 'ui-axis'); if (timed) put(axis, h('span', '', clock(t0)), h('span', '', clock((t0 + t1) / 2)), h('span', '', clock(t1)));
      rows = h('div', 'ui-docs'); if (mode !== 'loki') { var th = h('div', 'ui-doc ui-doc-h'); put(th, h('span'), h('span', '', '@timestamp'), h('span', '', 'Document')); rows.appendChild(th); }
      docs.forEach(function (d) { d.el = mode === 'loki' ? lokiRow(d) : kibanaRow(d); rows.appendChild(d.el); });
      put(main, head, hist, axis, rows); put(body, put(grid, side, main)); update();
    }
    function opener(d, row, make) {
      var det = null; row.setAttribute('aria-expanded', 'false');
      onKey(row, function () { if (!det) { det = h('div', 'ui-fold'); put(det, put(h('div'), make())); d.el.appendChild(det); void det.offsetHeight; } var on = !det.classList.contains('on'); det.classList.toggle('on', on); row.setAttribute('aria-expanded', on); });
    }
    function fieldTable(d) {
      var t = h('table', 'ui-kv'); Object.keys(d.f).forEach(function (k) {
        var r = h('tr'), td = h('td'), act = h('td', 'act'); td.innerHTML = mark(text(d.f[k]), k);
        put(act, button('', undefined, function () { addFilter(k, d.f[k], false); }, 'Оставить строки, где ' + k + ' такой же'), button('', undefined, function () { addFilter(k, d.f[k], true); }, 'Убрать строки, где ' + k + ' такой же'));
        act.children[0].appendChild(icon('plus')); act.children[1].appendChild(icon('minus')); put(t, put(r, act, h('th', '', k), td));
      }); return t;
    }
    function kibanaRow(d) {
      var wrap = h('div', 'ui-docwrap c-' + LCOLOR[d.level]), row = h('div', 'ui-doc'), doc = h('span', 'doc'), keys = Object.keys(d.f).sort(function (a, b) { var x = FIRST.indexOf(a), y = FIRST.indexOf(b); return (x < 0 ? 99 : x) - (y < 0 ? 99 : y); });
      if (hl) keys.sort(function (a, b) { return hit(b, text(d.f[b])) - hit(a, text(d.f[a])); });
      doc.innerHTML = keys.map(function (k) { return '<b>' + mark(k) + '</b> ' + mark(text(d.f[k]), k); }).join(' '); put(row, icon('chev'), h('span', 'ts', kibanaTime(d.ts)), doc); wrap.appendChild(row);
      opener(d, row, function () { return fieldTable(d); }); return wrap;
    }
    function lokiRow(d) {
      var wrap = h('div', 'ui-docwrap c-' + LCOLOR[d.level]), row = h('div', 'ui-loki'), m = h('span', 'msg'); m.innerHTML = mark(d.line); put(row, h('span', 'ts', d.ts), m); wrap.appendChild(row);
      opener(d, row, function () { return fieldTable(d); }); return wrap;
    }
    function update() {
      var on = docs.filter(pass), peak = 1, bins = []; for (var b = 0; b < NB; b++) bins.push({ total: 0 });
      on.forEach(function (d) { var k = Math.min(NB - 1, Math.floor((ts[d.i] - t0) / (t1 - t0) * NB)); bins[k][d.level] = (bins[k][d.level] || 0) + 1; bins[k].total++; peak = Math.max(peak, bins[k].total); });
      docs.forEach(function (d) { d.el.classList.toggle('off', on.indexOf(d) < 0); });
      count.textContent = mode === 'loki' ? 'Logs volume, строк: ' + on.length : on.length + ' ' + (on.length === 1 ? 'hit' : 'hits');
      chips.replaceChildren(); LORDER.slice().reverse().forEach(function (l) { var c = on.filter(function (d) { return d.level === l; }).length; if (c) chips.appendChild(put(h('span', 'c-' + LCOLOR[l]), h('i'), h('span', '', l + ' ' + c))); });
      Array.prototype.forEach.call(hist.children, function (c, k) {
        LORDER.forEach(function (l) { var s = c.querySelector('.l-' + l), x = bins[k][l] || 0; if (!s && x) { s = h('i', 'l-' + l + ' c-' + LCOLOR[l]); c.appendChild(s); void s.offsetHeight; } if (s) s.style.height = x / peak * 100 + '%'; });
        c.dataset.tip = '<b>' + (timed ? clock(t0 + k / NB * (t1 - t0)) : 'интервал ' + (k + 1)) + '</b><br>' + (bins[k].total ? LORDER.filter(function (l) { return bins[k][l]; }).map(function (l) { return l + ': <b>' + bins[k][l] + '</b>'; }).join('<br>') : 'строк нет');
      });
      pills.replaceChildren(); filters.forEach(function (f, k) { var p = h('span', 'ui-pill' + (f.neg ? ' neg' : '')); put(p, h('span', '', (f.neg ? 'NOT ' : '') + f.k + ': ' + f.v), button('', '×', function () { filters.splice(k, 1); update(); var next = pills.querySelector('button') || rows.querySelector('[role="button"]'); if (next) next.focus({ preventScroll: true }); }, 'Убрать фильтр ' + f.k)); pills.appendChild(p); });
      if (side) fields(on);
    }
    function fields(on) {
      var open = side.dataset.open, act = document.activeElement, back = act && side.contains(act) ? act.dataset.k : null; side.replaceChildren(h('p', '', 'Available fields')); var names = {};
      docs.forEach(function (d) { Object.keys(d.f).forEach(function (k) { names[k] = d.f[k]; }); });
      Object.keys(names).sort().forEach(function (k) {
        var b = button('ui-field', undefined, function () { side.dataset.open = side.dataset.open === k ? '' : k; fields(docs.filter(pass)); }); put(b, h('i', '', typeof names[k] === 'number' ? '#' : 'k'), h('span', '', k)); b.setAttribute('aria-expanded', open === k); b.dataset.k = k; side.appendChild(b); if (back === k) b.focus({ preventScroll: true });
        if (open !== k) return; var c = {}, total = 0; on.forEach(function (d) { if (d.f[k] !== undefined) { var x = text(d.f[k]); c[x] = (c[x] || 0) + 1; total++; } });
        var pop = h('div', 'ui-top'); Object.keys(c).sort(function (a, z) { return c[z] - c[a]; }).slice(0, 5).forEach(function (x) { var s = button('', undefined, function () { addFilter(k, x, false); }, 'Оставить строки, где ' + k + ' = ' + x), m = h('i'); s.dataset.k = k; m.style.width = c[x] / total * 100 + '%'; put(s, h('span', '', x), h('b', '', Math.round(c[x] / total * 100) + '%'), m); pop.appendChild(s); }); side.appendChild(pop);
      });
    }
    build(); if (!reduced()) { body.classList.add('is-wait'); once(body, function () { body.classList.remove('is-wait'); body.classList.add('is-in'); }); }
    return { setView: function (m) { mode = m; build(); } };
  }
  W['ui-logs'] = function (host) {
    var d = host.dataset, view = d.view === 'loki' ? 'loki' : 'kibana', api, lines = json(d.lines, null);
    var v = begin(host, 'Логи', { app: view === 'loki' ? 'grafana' : 'kibana', views: d.query ? [{ id: 'kibana', name: 'Kibana' }, { id: 'loki', name: 'Loki' }] : null, view: view, onView: function (m) { api.setView(m); } });
    api = logs(v, { lines: lines, query: d.query, kql: d.kql, highlight: d.highlight, view: view });
    var err = lines.filter(function (l) { return LEVEL[String(l.level).toLowerCase()] === 'error'; }).length;
    finish(host, v, 'Сверху запрос, под ним столбики «сколько строк пришло в каждый момент», ниже сами строки, новые сверху.' + (err ? ' Красным отмечены ошибки.' : ''), 'нажми на строку, чтобы увидеть поля, потом на «+» рядом с полем: останутся только похожие строки.' + (d.query ? ' Справа вверху можно посмотреть те же логи в другой системе.' : ''), err ? 'danger' : '', err ? 'Ошибок: <b>' + err + '</b>, они отмечены красным' : '');
  };

  /* ---------- Трейс: Jaeger и Grafana Tempo ----------
     o: spans [{id, parent, service, name, start, dur, status, attrs}], id, focus,
        count и errors: числа для шапки, если часть спанов свёрнута в одну строку */
  function trace(v, o) {
    var spans = o.spans, ui = v.ui, by = {}, kids = {}, svc = [], flat = [], depth = {};
    need(Array.isArray(spans) && spans.length && spans.length <= 80 && spans.every(function (s) { return s && typeof s.id === 'string' && typeof s.name === 'string' && isNum(s.start) && isNum(s.dur); }), 'data-spans: список {"id", "parent", "service", "name", "start", "dur", "status"} в мс.');
    spans.forEach(function (s) { by[s.id] = s; if (svc.indexOf(s.service) < 0) svc.push(s.service); });
    spans.forEach(function (s) { var p = s.parent && by[s.parent] && s.parent !== s.id ? s.parent : ''; (kids[p] = kids[p] || []).push(s); });
    (function walk(p, d) { (kids[p] || []).slice().sort(function (a, b) { return a.start - b.start; }).forEach(function (s) { if (depth[s.id] !== undefined) return; depth[s.id] = d; flat.push(s); walk(s.id, d + 1); }); })('', 0);
    var total = Math.max.apply(null, spans.map(function (s) { return s.start + s.dur; })) || 1, errs = o.errors != null ? o.errors : spans.filter(function (s) { return s.status === 'error'; }).length, root = flat[0];
    function sc(s) { return 's-' + svc.indexOf(s.service) % 6; }
    function pct(x) { return x / total * 100 + '%'; }
    var head = h('div', 'ui-tr-head'), ttl = h('h4', 'ui-title'); put(ttl, h('span', '', (root.service || '') + ': ' + root.name + ' '), h('code', '', (o.id || '').slice(0, 7)));
    var meta = h('div', 'ui-meta'); [['Duration', dur(total)], ['Services', svc.length], ['Depth', Math.max.apply(null, flat.map(function (s) { return depth[s.id]; })) + 1], ['Total Spans', o.count || spans.length]].concat(errs ? [['Errors', errs]] : []).forEach(function (m) { put(meta, put(h('span', m[0] === 'Errors' ? 'c-red' : ''), h('span', '', m[0]), h('b', '', String(m[1])))); });
    put(head, h('p', 'ui-sub', v.title), ttl, meta);
    var mini = h('div', 'ui-mini'); mini.setAttribute('aria-hidden', 'true'); flat.forEach(function (s, i) { var b = h('i', s.status === 'error' ? 'err' : sc(s)); b.style.cssText = 'left:' + pct(s.start) + ';width:' + pct(s.dur) + ';top:' + (i + 0.5) / flat.length * 100 + '%'; mini.appendChild(b); });
    var scroll = h('div', 'ui-scroll'), wf = h('div', 'ui-wf'), rul = h('div', 'ui-span ui-ruler'), rt = h('div', 'ui-line'); [0, 1, 2, 3, 4].forEach(function (k) { var s = h('span', '', k ? dur(total * k / 4) : '0ms'); s.style.left = k * 25 + '%'; rt.appendChild(s); });
    put(wf, put(rul, h('div', 'ui-op', 'Service & Operation'), rt)); var closed = {}, els = {};
    flat.forEach(function (s, i) {
      var box = h('div', 'ui-spanbox'), row = h('div', 'ui-span ' + sc(s) + (s.id === o.focus ? ' focus' : '')), op = h('div', 'ui-op'); row.style.setProperty('--i', Math.min(i, 24));
      for (var d = 0; d < depth[s.id]; d++) op.appendChild(h('span', 'ind'));
      if (kids[s.id]) { var tw = button('tw', undefined, function (e) { e.stopPropagation(); closed[s.id] = !closed[s.id]; tw.setAttribute('aria-expanded', !closed[s.id]); fold(); }, 'Свернуть или развернуть вложенные'); tw.setAttribute('aria-expanded', 'true'); tw.appendChild(icon('chev')); op.appendChild(tw); } else op.appendChild(h('span', 'tw'));
      if (s.status === 'error') { var er = h('span', 'er'); er.appendChild(icon('bang')); op.appendChild(er); }
      put(op, h('b', '', s.service || ''), h('span', 'nm', s.name));
      var ln = h('div', 'ui-line'), bar = h('i', 'dur' + (s.status === 'error' ? ' err' : '')), lab = h('span', 'lab', dur(s.dur)), a = s.start / total * 100, w = s.dur / total * 100; bar.style.left = a + '%'; bar.style.width = w + '%';
      if (a + w < 82) lab.style.left = 'calc(' + (a + w) + '% + 6px)'; else if (a > 18) lab.style.right = 'calc(' + (100 - a) + '% + 6px)'; else { lab.style.right = 'calc(' + (100 - a - w) + '% + 6px)'; lab.classList.add('in'); }
      put(ln, bar, lab); put(row, op, ln);
      var det = h('div', 'ui-fold'), inner = h('div'), kv = h('table', 'ui-kv'), attrs = s.attrs || {}, keys = Object.keys(attrs); keys.forEach(function (k) { put(kv, put(h('tr'), h('th', '', k), h('td', '', typeof attrs[k] === 'object' ? JSON.stringify(attrs[k]) : String(attrs[k])))); });
      var dm = h('div', 'ui-meta'); [['Service', s.service || ''], ['Duration', dur(s.dur)], ['Start Time', dur(s.start)]].forEach(function (m) { put(dm, put(h('span'), h('span', '', m[0]), h('b', '', m[1]))); });
      put(det, put(inner, put(h('div', 'ui-sd ' + sc(s)), put(h('div', 'ui-sd-h'), h('b', '', s.name), dm), keys.length ? h('p', '', 'Tags') : null, keys.length ? kv : null)));
      function set(on) { det.classList.toggle('on', on); row.setAttribute('aria-expanded', on); } set(s.id === o.focus);
      onKey(row, function () { set(!det.classList.contains('on')); });
      row.addEventListener('pointermove', function (e) { v.showTip('<b>' + esc(s.name) + '</b><br>' + esc(s.service || '') + '<br>' + dur(s.dur) + ', ' + fmt(w, w < 10 ? 1 : 0) + '% трейса<br>старт +' + dur(s.start) + (s.status === 'error' ? '<br>ошибка' : ''), e.clientX, e.clientY); }); row.addEventListener('pointerleave', v.hideTip);
      put(box, row, det); wf.appendChild(box); els[s.id] = box;
    });
    function fold() { flat.forEach(function (s) { var p = by[s.parent], off = false; for (var g = 0; p && g < 80; g++) { if (closed[p.id]) off = true; p = by[p.parent]; } els[s.id].classList.toggle('off', off); }); }
    put(ui.body, head, mini, put(scroll, wf));
    if (!reduced()) { ui.body.classList.add('is-wait'); once(ui.body, function () { ui.body.classList.remove('is-wait'); }); }
    return { total: total, by: by };
  }
  W['ui-trace'] = function (host) {
    var d = host.dataset, skin = d.view === 'tempo' ? 'tempo' : 'jaeger';
    function set(m) { v.ui.setApp(m === 'tempo' ? 'grafana' : 'jaeger'); v.ui.setCrumbs(m === 'tempo' ? ['Explore', 'Tempo'] : ['Search', 'Trace']); }
    var v = begin(host, 'Трейс', { app: 'jaeger', views: [{ id: 'jaeger', name: 'Jaeger' }, { id: 'tempo', name: 'Tempo' }], view: skin, onView: set }); set(skin);
    var t = trace(v, { spans: json(d.spans, null), id: d.traceId, focus: d.focus }), f = t.by[d.focus];
    finish(host, v, 'Каждая строка: один шаг запроса (спан). Полоса показывает, когда шаг начался и сколько длился, вложенные шаги сдвинуты вправо, красные закончились ошибкой.' + (f ? ' Выделен «' + esc(f.name) + '» (' + esc(f.service || '') + '): ' + dur(f.dur) + ', это ' + Math.round(f.dur / t.total * 100) + '% всего времени.' : ''), 'нажми на строку, чтобы открыть теги спана. Стрелка слева сворачивает вложенные шаги.',
      f ? 'warning' : '', f ? 'Смотри на «' + esc(f.name) + '»: ' + dur(f.dur) + ', это ' + Math.round(f.dur / t.total * 100) + '% времени' : '');
  };

  /* ---------- Жизнь алерта ---------- */
  var STATE = { inactive: { name: 'Inactive', color: 'gray' }, pending: { name: 'Pending', color: 'yellow' }, firing: { name: 'Firing', color: 'red' }, resolved: { name: 'Resolved', color: 'green' } };
  W['ui-alert'] = function (host) {
    var d = host.dataset, xs = array(d.x, 'data-x').map(String), vals = array(d.values, 'data-values').map(function (x) { return x === '' || x === null ? null : Number(x); }), thr = Number(d.threshold), n = xs.length;
    var forN = Math.max(0, Math.round(Number(d.for || 0))), gw = Math.max(0, Math.round(Number(d.groupWait || 0))), unit = d.unit || '', name = d.name || 'Alert', st = [], run = 0, from = null, notify = null;
    need(vals.length === n && vals.every(function (x) { return x === null || isNum(x); }) && isNum(thr), 'ui-alert: data-values той же длины, что data-x, и числовой data-threshold.');
    vals.forEach(function (x, i) { var p = st[i - 1]; if (x !== null && x > thr) { run++; st.push(run > forN ? 'firing' : 'pending'); if (run === forN + 1 && from === null) from = i; } else { st.push(p === 'firing' || p === 'resolved' ? 'resolved' : 'inactive'); run = 0; } });
    if (from !== null && st[from + gw] === 'firing') notify = from + gw;
    var v = begin(host, 'Alert: ' + name, { app: 'grafana', crumbs: ['Alerting', 'Alert rules', name] }), p = panelHead(v.title, 'value > ' + thr + (forN ? '  for: ' + forN + ' ' + L.plural(forN, 'точка', 'точки', 'точек') : '') + (gw ? '  group_wait: ' + gw : '')); v.ui.body.appendChild(p);
    var c = timeseries(p, { title: name, xs: xs, series: [{ name: name, values: vals, color: 'blue' }], unit: unit, thresholds: [{ value: thr, color: 'red', label: 'threshold' }], states: st.map(function (s) { return STATE[s]; }), notify: notify, legend: false, noPoints: true, reveal: false, height: 230 }, tipOf(v));
    p.appendChild(dataTable(xs, [{ name: name, values: vals }], unit));
    var first = st.findIndex(function (s) { return s !== 'inactive'; }), res = st.indexOf('resolved'), txt;
    if (first < 0) txt = 'Метрика ни разу не поднялась выше порога ' + esc(fv(thr, unit)) + ': алерт остаётся Inactive.';
    else txt = 'Значение впервые стало выше ' + esc(fv(thr, unit)) + ' в ' + esc(xs[first]) + '. ' + (forN ? 'Дальше алерт ждёт (Pending) ' + forN + ' ' + L.plural(forN, 'точку', 'точки', 'точек') + ', чтобы не сработать на случайный всплеск. ' : '') + (from === null ? 'Условие держалось недолго, поэтому Firing не наступил и уведомления не будет.' : 'Firing с ' + esc(xs[from]) + '. ' + (notify !== null ? 'Alertmanager отправит уведомление в ' + esc(xs[notify]) + (gw ? ' (после group_wait)' : '') + '.' : 'Алерт погас раньше, чем закончился group_wait, поэтому уведомление не уйдёт.') + (res >= 0 ? ' Resolved с ' + esc(xs[res]) + '.' : ''));
    finish(host, v, txt, 'наведи на график: в подсказке время, значение и состояние алерта в этот момент.');
    var k = 0; L.animate(v, function (dt) { k = Math.min(1, k + dt / 5); c.reveal(k); return k < 1; }, function () { c.reveal(1); }, function () { k = 0; c.reveal(0); });
  };

  /* ---------- Alertmanager: список алертов ----------
     groups [{labels: {}, receiver, alerts: [{name, severity, since, labels, summary, state: active|silenced|inhibited}]}] */
  W['ui-alerts'] = function (host) {
    var groups = json(host.dataset.groups, null); need(Array.isArray(groups) && groups.length && groups.every(function (g) { return g && Array.isArray(g.alerts) && g.alerts.length; }), 'data-groups: список {"labels": {}, "receiver": "...", "alerts": [{"name", "severity", "since", "labels", "summary"}]}.');
    var v = begin(host, 'Alerts', { app: 'alertmanager', crumbs: ['Alerts'] }), all = groups.reduce(function (a, g) { return a.concat(g.alerts); }, []), quiet = all.filter(function (a) { return a.state && a.state !== 'active'; }).length, bar = h('div', 'ui-tools'), list = h('div'), els = [];
    bar.appendChild(h('b', '', v.title)); v.ui.body.appendChild(bar); v.ui.body.appendChild(list);
    function lab(k, x) { return h('span', 'ui-lab', k + '="' + x + '"'); }
    groups.forEach(function (g) {
      var box = h('div', 'ui-grp'), gh = h('div', 'ui-gh'); Object.keys(g.labels || {}).forEach(function (k) { gh.appendChild(lab(k, g.labels[k])); }); if (!gh.firstChild) gh.appendChild(h('span', '', 'Not grouped'));
      put(gh, h('small', '', g.alerts.length + ' ' + (g.alerts.length === 1 ? 'alert' : 'alerts') + (g.receiver ? ', receiver: ' + g.receiver : ''))); box.appendChild(gh);
      g.alerts.forEach(function (a, i) {
        var sev = { critical: 'red', page: 'red', warning: 'yellow', info: 'blue' }[a.severity] || 'gray', c = h('div', 'ui-al c-' + sev), row = h('div', 'ui-al-h'), ls = h('div', 'ui-al-l'); c.style.setProperty('--i', i);
        put(row, h('b', '', a.name), a.severity ? h('span', 'ui-badge', a.severity) : null, a.state && a.state !== 'active' ? h('span', 'ui-badge c-gray', a.state) : null, a.since ? h('small', '', a.since) : null);
        Object.keys(a.labels || {}).forEach(function (k) { ls.appendChild(lab(k, a.labels[k])); }); put(c, row, a.summary ? h('p', '', a.summary) : null, ls); box.appendChild(c); els.push([c, a, box]);
      }); list.appendChild(box);
    });
    function show(on) { groups.forEach(function (g, i) { list.children[i].classList.toggle('off', !on && g.alerts.every(function (a) { return a.state && a.state !== 'active'; })); }); els.forEach(function (e) { e[0].classList.toggle('off', !on && !!e[1].state && e[1].state !== 'active'); }); }
    if (quiet) { var b = button('ui-toggle', 'Silenced и Inhibited (' + quiet + ')', function () { var on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', on); show(on); }); b.setAttribute('aria-pressed', 'false'); bar.appendChild(b); show(false); }
    finish(host, v, 'Alertmanager собирает похожие алерты в группы, чтобы пришло одно сообщение, а не десять. Здесь ' + groups.length + ' ' + L.plural(groups.length, 'группа', 'группы', 'групп') + ', активных алертов ' + (all.length - quiet) + '.', quiet ? 'нажми «Silenced и Inhibited»: появятся алерты, о которых сейчас не сообщают.' : all.length > groups.length ? 'сравни подписи группы и подписи алертов: общие вынесены в заголовок.' : '');
  };

  /* ---------- Prometheus Targets ---------- */
  W['ui-targets'] = function (host) {
    var list = json(host.dataset.targets, null); need(Array.isArray(list) && list.length && list.length <= 60 && list.every(function (t) { return t && typeof t.job === 'string' && typeof t.endpoint === 'string'; }), 'data-targets: список {"job", "endpoint", "state", "labels", "last", "duration", "error"}.');
    var v = begin(host, 'Targets', { app: 'prometheus', crumbs: ['Status', 'Target health'] }), jobs = [], by = {}, bad = list.filter(function (t) { return t.state !== 'up'; }).length, bar = h('div', 'ui-tools');
    list.forEach(function (t) { if (!by[t.job]) { by[t.job] = []; jobs.push(t.job); } by[t.job].push(t); }); put(bar, h('b', '', v.title)); v.ui.body.appendChild(bar);
    var timed = list.some(function (t) { return t.last || t.duration; });
    var only = false, all = button('ui-toggle', 'All (' + list.length + ')', function () { set(false); }), un = button('ui-toggle', 'Unhealthy (' + bad + ')', function () { set(true); }), els = []; put(bar, all, un);
    function set(x) { only = x; all.setAttribute('aria-pressed', !x); un.setAttribute('aria-pressed', x); els.forEach(function (e) { e[0].classList.toggle('off', only && !e[1]); }); }
    jobs.forEach(function (j) {
      var ts = by[j], up = ts.filter(function (t) { return t.state === 'up'; }).length, box = h('details', 'ui-pool c-' + (up === ts.length ? 'green' : up ? 'yellow' : ts.some(function (t) { return t.state === 'down'; }) ? 'red' : 'gray')), sm = h('summary'), t = h('table', 'ui-tbl'), tb = h('tbody'); box.open = true;
      put(sm, h('b', '', j), h('small', '', up + ' / ' + ts.length + ' up')); t.innerHTML = '<thead><tr><th>Endpoint</th><th>Labels</th>' + (timed ? '<th>Last scrape</th>' : '') + '<th>State</th></tr></thead>';
      ts.forEach(function (x, i) {
        var s = x.state === 'up' || x.state === 'down' ? x.state : 'unknown', r = h('tr'); r.style.setProperty('--i', i);
        r.innerHTML = '<td class="ep">' + esc(x.endpoint) + '</td><td>' + Object.keys(x.labels || {}).map(function (k) { return '<span class="ui-lab">' + esc(k) + '="' + esc(x.labels[k]) + '"</span>'; }).join('') + '</td>' + (timed ? '<td class="nw">' + esc([x.last, x.duration].filter(Boolean).join(', ')) + '</td>' : '') + '<td><span class="ui-badge c-' + (s === 'up' ? 'green' : s === 'down' ? 'red' : 'gray') + '">' + s.toUpperCase() + '</span></td>'; tb.appendChild(r); els.push([r, s !== 'up']);
        if (x.error) { var e = h('tr', 'er'), td = h('td', '', x.error); td.colSpan = timed ? 4 : 3; e.appendChild(td); tb.appendChild(e); els.push([e, true]); }
      }); put(box, sm, put(h('div', 'ui-scroll'), put(t, tb))); v.ui.body.appendChild(box); els.push([box, up < ts.length]);
    }); set(false);
    var down = list.filter(function (t) { return t.state === 'down'; })[0];
    finish(host, v, 'Здесь видно, с каких адресов Prometheus собирает метрики и удаётся ли ему это. ' + (bad ? 'Не работает: ' + bad + (down && down.error ? ', причина написана красным под адресом («' + esc(down.error) + '»).' : '.') : 'Все адреса отвечают.'), bad ? 'нажми Unhealthy: останутся только проблемные адреса.' : 'нажми на название job, чтобы свернуть группу.',
      bad ? 'danger' : 'ok', bad ? 'Не отвечает адресов: <b>' + bad + '</b>, причина под ними красным' : 'Все адреса отвечают');
  };

  /* ---------- Терминал ----------
     steps [{cmd, out, mark: ["что подсветить"], prompt, wait}], data-prompt, data-title */
  W['ui-terminal'] = function (host) {
    var d = host.dataset, steps = json(d.steps, null); need(Array.isArray(steps) && steps.length && steps.length <= 20 && steps.every(function (s) { return s && typeof s.cmd === 'string'; }), 'data-steps: список {"cmd": "команда", "out": "вывод", "mark": ["что подсветить"]}.');
    var v = begin(host, 'Терминал', { app: 'terminal', crumbs: d.title ? [d.title] : [] }), scr = h('div', 'ui-term'), plan = [], t = 0, now = 0; scr.tabIndex = 0; scr.setAttribute('role', 'region'); scr.setAttribute('aria-label', v.title); v.ui.body.appendChild(scr);
    steps.forEach(function (s) {
      var row = h('div', 'cmd'), seen = h('span'), rest = h('span', 'rest'), type = Math.min(1.4, 0.2 + s.cmd.length * 0.03), cur = h('i', 'cur'); put(row, h('b', '', s.prompt || d.prompt || '$'), seen, cur, rest); rest.textContent = s.cmd; scr.appendChild(row);
      plan.push({ at: t, end: t + type, row: row, seen: seen, rest: rest, cmd: s.cmd }); t += type + (s.wait || 0.35);
      if (s.out) s.out.replace(/\n$/, '').split('\n').forEach(function (line) { var e = h('div', 'out'); e.innerHTML = marked(line, s.mark) || '&nbsp;'; scr.appendChild(e); plan.push({ at: t, row: e }); t += 0.07; }); t += 0.5;
    });
    function at(x) { now = x; plan.forEach(function (p) { p.row.classList.toggle('off', x < p.at); if (p.cmd) { var k = Math.floor(Math.max(0, Math.min(1, (x - p.at) / (p.end - p.at))) * p.cmd.length); if (k !== p.k) { p.k = k; p.seen.textContent = p.cmd.slice(0, k); p.rest.textContent = p.cmd.slice(k); } p.row.classList.toggle('typing', x >= p.at && x < p.end); } }); }
    finish(host, v, '', '');
    L.animate(v, function (dt) { at(now + dt); return now < t; }, function () { at(1e9); }, function () { at(0); });
  };

  /* ---------- Граф колонками слева направо: CI и Argo CD ----------
     nodes [{id, needs: [...], col}], card(n) возвращает элемент. На узком экране прокручивается вбок. */
  function graph(el, nodes, card) {
    var by = {}, cols = []; nodes.forEach(function (n) { by[n.id] = n; });
    function col(n, g) { if (isNum(n.col)) return n.col; if (g > 20) return 0; return (n.needs || []).reduce(function (m, id) { return by[id] ? Math.max(m, col(by[id], (g || 0) + 1) + 1) : m; }, 0); }
    var sc = h('div', 'ui-scroll'), box = h('div', 'ui-graph'), svg = node('svg', { class: 'ui-edges', 'aria-hidden': 'true' }), els = {}; box.appendChild(svg);
    nodes.forEach(function (n) { var c = col(n, 0); while (cols.length <= c) { cols.push(h('div', 'ui-col')); box.appendChild(cols[cols.length - 1]); } els[n.id] = card(n); cols[c].appendChild(els[n.id]); });
    function edges() {
      var r = box.getBoundingClientRect(); svg.replaceChildren(); svg.setAttribute('width', 0); svg.setAttribute('height', 0);  // иначе прежний размер войдёт в замер
      svg.setAttribute('width', box.scrollWidth); svg.setAttribute('height', box.scrollHeight);
      nodes.forEach(function (n) { (n.needs || []).forEach(function (id) { if (!els[id]) return; var a = els[id].getBoundingClientRect(), b = els[n.id].getBoundingClientRect(), x1 = a.right - r.left, y1 = a.top + a.height / 2 - r.top, x2 = b.left - r.left, y2 = b.top + b.height / 2 - r.top, m = (x2 - x1) / 2; svg.appendChild(node('path', { d: 'M' + x1 + ',' + y1 + 'C' + (x1 + m) + ',' + y1 + ' ' + (x2 - m) + ',' + y2 + ' ' + x2 + ',' + y2 })); }); });
    }
    put(el, put(sc, box)); new ResizeObserver(edges).observe(box); edges(); return { els: els, cols: cols };
  }

  /* ---------- CI: GitHub Actions и GitLab ----------
     data-provider github|gitlab, jobs [{id, name, stage, needs, status, dur (с), steps: [{name, status, dur, log}]}] */
  var ST = { success: ['green', 'check', 'успешно'], failed: ['red', 'cross', 'упало'], skipped: ['gray', 'skip', 'пропущено'], manual: ['gray', 'clock', 'ждёт ручного запуска'], waiting: ['gray', 'clock', 'ждёт'], running: ['yellow', 'sync', 'идёт'], canceled: ['gray', 'skip', 'отменено'] };
  function setStatus(el, s) { var x = ST[s] || ST.waiting; if (el.dataset.s === s) return; el.dataset.s = s; el.className = 'ui-st c-' + x[0] + (s === 'running' ? ' spin' : ''); el.replaceChildren(icon(x[1])); el.title = x[2]; }
  W['ui-pipeline'] = function (host) {
    var d = host.dataset, jobs = json(d.jobs, null), lab = d.provider === 'gitlab'; need(Array.isArray(jobs) && jobs.length && jobs.length <= 24 && jobs.every(function (j) { return j && typeof j.name === 'string' && (!j.status || ST[j.status]); }), 'data-jobs: список {"name", "needs": [], "status": "success|failed|skipped|manual", "dur": секунды, "steps": [...]}.');
    jobs.forEach(function (j) { j.id = j.id || j.name; j.status = j.status || 'success'; });
    var stages = []; if (jobs.every(function (j) { return j.stage; })) { jobs.forEach(function (j) { if (stages.indexOf(j.stage) < 0) stages.push(j.stage); j.col = stages.indexOf(j.stage); }); if (!jobs.some(function (j) { return j.needs; })) jobs.forEach(function (j) { if (j.col) j.needs = jobs.filter(function (q) { return q.col === j.col - 1; }).map(function (q) { return q.id; }); }); }
    var v = begin(host, 'Pipeline', { app: lab ? 'gitlab' : 'github', crumbs: d.crumbs ? d.crumbs.split('/').map(function (s) { return s.trim(); }) : [lab ? 'Pipelines' : 'Actions'] }), top = h('div', 'ui-tools'), all = h('span', 'ui-st'), fail = jobs.some(function (j) { return j.status === 'failed'; }); put(top, all, h('b', '', v.title), d.event ? h('small', '', d.event) : null); v.ui.body.appendChild(top);
    var det = h('div', 'ui-job'), open = null, times = {}, end = 0;
    (function plan() { var done = {}; function calc(j, g) { if (done[j.id]) return done[j.id]; var s = 0; if (g < 25) (j.needs || []).forEach(function (id) { var q = jobs.filter(function (x) { return x.id === id; })[0]; if (q) s = Math.max(s, calc(q, g + 1).end); }); var run = j.status === 'success' || j.status === 'failed'; return (done[j.id] = { start: s, end: s + (run ? Math.min(2.4, 0.7 + (j.dur || 10) / 60) : 0.05) }); } jobs.forEach(function (j) { times[j.id] = calc(j, 0); end = Math.max(end, times[j.id].end); }); })();
    var g = graph(v.ui.body, jobs, function (j) { var c = h('div', 'ui-jobcard'), s = h('span', 'ui-st'); j.st = s; setStatus(s, j.status); put(c, s, h('b', '', j.name), j.dur ? h('small', '', dur(j.dur * 1000)) : null); onKey(c, function () { show(j); }); j.el = c; return c; });
    stages.forEach(function (s, i) { if (g.cols[i]) g.cols[i].insertBefore(h('div', 'ui-stage', s), g.cols[i].firstChild); }); v.ui.body.appendChild(det);
    function show(j) {
      if (open) open.el.classList.remove('sel'); open = j; j.el.classList.add('sel'); det.replaceChildren(h('b', '', j.name)); if (!(j.steps || []).length) { det.appendChild(h('small', '', 'Итог: ' + ST[j.status][2] + '.')); return; }
      j.steps.forEach(function (s) { var x = typeof s === 'string' ? { name: s } : s, r = h(x.log ? 'details' : 'div', 'ui-step'), l = h(x.log ? 'summary' : 'div'), st = h('span', 'ui-st'); setStatus(st, x.status || 'success'); put(l, st, h('span', '', x.name), x.dur ? h('small', '', dur(x.dur * 1000)) : null); put(r, l, x.log ? h('pre', '', x.log) : null); if (x.status === 'failed' && x.log) r.open = true; det.appendChild(r); });
    }
    show(jobs.filter(function (j) { return j.status === 'failed'; })[0] || jobs.filter(function (j) { return (j.steps || []).length; })[0] || jobs[0]);
    var now = 0; function at(x) { now = x; jobs.forEach(function (j) { var q = times[j.id]; setStatus(j.st, x >= q.end ? j.status : x >= q.start && (j.status === 'success' || j.status === 'failed') ? 'running' : 'waiting'); }); setStatus(all, x >= end ? (fail ? 'failed' : 'success') : 'running'); }
    finish(host, v, fail ? 'Прогон красный: упала задача «' + esc(jobs.filter(function (j) { return j.status === 'failed'; })[0].name) + (jobs.some(function (j) { return j.status === 'skipped'; }) ? '», и всё, что от неё зависело, не запускалось.' : '».') : 'Задачи идут слева направо: следующая ждёт, пока закончатся те, от которых к ней идут линии.', 'нажми на задачу, чтобы увидеть её шаги внизу.',
      fail ? 'danger' : 'ok', fail ? 'Упала задача «' + esc(jobs.filter(function (j) { return j.status === 'failed'; })[0].name) + '»: дальше всё встало' : '');
    L.animate(v, function (dt) { at(now + dt); return now < end; }, function () { at(1e9); }, function () { at(0); });
  };

  /* ---------- Argo CD: дерево ресурсов ----------
     nodes [{id, parent, kind, name, health: Healthy|Progressing|Degraded|Missing, sync: Synced|OutOfSync, info}] */
  var HEALTH = { Healthy: ['green', 'heart'], Progressing: ['blue', 'sync'], Degraded: ['red', 'heart'], Missing: ['yellow', 'bang'], Suspended: ['gray', 'clock'] };
  W['ui-gitops'] = function (host) {
    var d = host.dataset, nodes = json(d.nodes, null); need(Array.isArray(nodes) && nodes.length && nodes.length <= 30 && nodes.every(function (n) { return n && n.id && n.kind && n.name && (!n.health || HEALTH[n.health]); }), 'data-nodes: список {"id", "parent", "kind", "name", "health": "Healthy|Progressing|Degraded|Missing", "sync": "Synced|OutOfSync"}.');
    nodes.forEach(function (n) { n.needs = n.parent ? [n.parent] : []; }); var app = nodes[0], v = begin(host, app.name, { app: 'argo', crumbs: ['Applications', app.name] }), top = h('div', 'ui-argo');
    function pair(k, val, ok) { var c = h('div', ok ? 'c-green' : 'c-yellow'); put(c, h('small', '', k), h('b', '', val)); return c; }
    var hs = app.health || 'Healthy', hb = pair('APP HEALTH', hs, hs === 'Healthy'); hb.className = 'c-' + HEALTH[hs][0]; put(top, hb, pair('SYNC STATUS', app.sync || 'Synced', (app.sync || 'Synced') === 'Synced'), d.revision ? pair('REVISION', d.revision, true) : null); put(v.ui.body, d.title ? h('h4', 'ui-title', d.title) : null, top);
    graph(v.ui.body, nodes, function (n) {
      var c = h('div', 'ui-res'), st = h('span', 'ui-res-s'), x = HEALTH[n.health || 'Healthy']; c.tabIndex = 0; put(c, h('i', '', n.kind.replace(/[a-z]/g, '').slice(0, 3) || n.kind.slice(0, 2)), put(h('div'), h('b', '', n.name), h('small', '', n.kind)), st);
      if (n.health) { var a = h('span', 'c-' + x[0]); a.appendChild(icon(x[1], n.health === 'Progressing' ? 'spin' : '')); st.appendChild(a); } if (n.sync) { var b = h('span', 'c-' + (n.sync === 'Synced' ? 'green' : 'yellow')); b.appendChild(icon(n.sync === 'Synced' ? 'check' : 'sync')); st.appendChild(b); }
      function show(e) { var r = c.getBoundingClientRect(); v.showTip('<b>' + esc(n.kind + '/' + n.name) + '</b>' + (n.health ? '<br>Health: ' + n.health : '') + (n.sync ? '<br>Sync: ' + esc(n.sync) : '') + (n.info ? '<br>' + esc(n.info) : ''), e.clientX || r.left + 20, e.clientY || r.top + 20); }
      point(c, show, v.hideTip); c.addEventListener('focus', show); c.addEventListener('blur', v.hideTip); return c;
    });
    finish(host, v, 'Слева приложение, правее всё, что оно создало в кластере. Сердечко: ресурс здоров. Галочка: в кластере то же, что в Git.', 'наведи на карточку: в подсказке здоровье и синхронизация ресурса.');
  };

  /* ---------- Locust ----------
     rows [{method, name, requests, fails, median, p95, p99, avg, max, rps}], нужны name и requests, строка Aggregated идёт последней, data-users, data-host, data-x + data-rps, data-p50, data-p95, data-users-series */
  W['ui-locust'] = function (host) {
    var d = host.dataset, rows = json(d.rows, null); need(Array.isArray(rows) && rows.length && rows.every(function (r) { return r && r.name && isNum(r.requests); }), 'data-rows: список {"method", "name", "requests", "fails", "median", "p95", "p99", "avg", "rps"}.');
    var v = begin(host, 'Locust', { app: 'locust', crumbs: d.title ? [d.title] : [] }), req = 0, fl = 0, rps = 0; var sum = rows.filter(function (r) { return r.name === 'Aggregated'; }); (sum.length ? sum : rows).forEach(function (r) { req += r.requests; fl += r.fails || 0; rps += r.rps || 0; });
    function has(k) { return rows.some(function (r) { return r[k] != null; }); }
    var top = h('div', 'ui-argo'); [['HOST', d.host || 'http://localhost:8000'], ['STATUS', d.status || 'RUNNING'], ['USERS', d.users || ''], ['RPS', has('rps') ? fmt(rps, 1) : ''], ['FAILURES', has('fails') ? fmt(fl / (req || 1) * 100, 1) + '%' : '']].forEach(function (p) { if (p[1] === '') return; put(top, put(h('div', p[0] === 'FAILURES' && fl ? 'c-red' : ''), h('small', '', p[0]), h('b', '', p[1]))); });
    var tabs = h('div', 'ui-tabs'), a = h('div'), b = h('div'), x = d.x ? array(d.x, 'data-x').map(String) : null; b.hidden = true; put(v.ui.body, top, tabs, a, b);
    var cols = [['Type', 'method'], ['Name', 'name'], ['# Requests', 'requests'], ['# Fails', 'fails'], ['Median (ms)', 'median'], ['95%ile (ms)', 'p95'], ['99%ile (ms)', 'p99'], ['Average (ms)', 'avg'], ['Max (ms)', 'max'], ['Current RPS', 'rps']].filter(function (c) { return has(c[1]); });
    table(a, cols.map(function (c) { return c[0]; }), rows.map(function (r) { return cols.map(function (c) { return r[c[1]]; }); }), { pin: rows.findIndex(function (r) { return r.name === 'Aggregated'; }) }, tipOf(v));
    if (x) {
      var made = false, ta = button('', 'Statistics', function () { pick(true); }), tb = button('', 'Charts', function () { pick(false); }); put(tabs, ta, tb);
      var pick = function (s) { a.hidden = !s; b.hidden = s; ta.setAttribute('aria-pressed', s); tb.setAttribute('aria-pressed', !s); if (!s && !made) { made = true; [['Total Requests per Second', [['RPS', d.rps, 'green'], ['Failures/s', d.failures, 'red']], ''], ['Response Times (ms)', [['50th percentile', d.p50, 'yellow'], ['95th percentile', d.p95, 'purple']], 'ms'], ['Number of Users', [['Users', d.usersSeries, 'blue']], '']].forEach(function (c) { var s = c[1].filter(function (q) { return q[1]; }).map(function (q) { return { name: q[0], values: array(q[1], q[0]).map(function (n) { return n === null || n === '' ? null : Number(n); }), color: q[2] }; }); if (!s.length) return; checkSeries(s, x); var p = panelHead(c[0]); b.appendChild(p); timeseries(p, { title: c[0], xs: x, series: s, unit: c[2], height: 200 }, tipOf(v)); }); } }; pick(true);
    }
    finish(host, v, 'Одна строка на один вид запроса. Median: половина ответов быстрее этого числа, 95%ile: быстрее него 95 из 100.', (x ? 'открой Charts, чтобы увидеть то же во времени.' : 'нажми на заголовок колонки, чтобы отсортировать запросы.'));
  };

  /* ---------- Дашборд ----------
     panels [{type: line|bar|stat|table, w: 1..12, title, query, x, series, unit, thresholds, annotations, stack, stats, columns, rows}], data-x общий, data-vars {"service": "shop"} */
  W['ui-dashboard'] = function (host) {
    var d = host.dataset, list = json(d.panels, null), vars = json(d.vars, {}) || {}, X = d.x ? array(d.x, 'data-x').map(String) : null; need(Array.isArray(list) && list.length && list.length <= 12, 'data-panels: 1–12 панелей {"type", "w", "title", ...}.');
    var v = begin(host, 'Дашборд', { app: 'grafana', crumbs: ['Dashboards', d.title || 'Дашборд'], time: X ? X[0] + ' – ' + X[X.length - 1] : '' }), sync = [], grid = h('div', 'ui-grid'), vs = h('div', 'ui-vars');
    Object.keys(vars).forEach(function (k) { put(vs, put(h('span', 'ui-var'), h('small', '', k), h('b', '', vars[k]))); }); if (vs.firstChild) v.ui.body.appendChild(vs); v.ui.body.appendChild(grid);
    list.forEach(function (p) {
      var c = h('div', 'ui-cell'); c.style.setProperty('--w', Math.max(1, Math.min(12, p.w || 6))); grid.appendChild(c);
      if (p.type === 'stat') { stats(c, p.stats || [p], tipOf(v)); return; }
      var box = panelHead(p.title, p.query); c.appendChild(box);
      if (p.type === 'table') { table(box, p.columns, p.rows, {}, tipOf(v)); return; }
      var xs = (p.x || X || []).map(String); checkSeries(p.series, xs);
      timeseries(box, { title: p.title, xs: xs, series: p.series.map(function (s, i) { return { name: s.name, values: s.values, unit: s.unit, color: colorOf(s.color, i) }; }), unit: p.unit, type: p.type || 'line', thresholds: p.thresholds, annotations: p.annotations, stack: p.stack, height: p.height || 180, sync: p.x ? null : sync }, tipOf(v));
      box.appendChild(put(h('div', 'ui-sr'), dataTable(xs, p.series, p.unit).querySelector('table')));  // для программ чтения с экрана
    });
    finish(host, v, '', 'веди мышью по любому графику: линия времени движется на всех панелях сразу, так ищут, что случилось в один момент.');
  };

  window.LTUI = { chrome: chrome, begin: begin, finish: finish, tip: tipOf, timeseries: timeseries, stats: stats, table: table, point: point, logs: logs, trace: trace, graph: graph, panelHead: panelHead, highlight: highlight, toKql: toKql, tween: tween, once: once, icon: icon, fv: fv, dur: dur, colors: COLORS };
})();
