/* Схемы уроков. Автор пишет обычный блок mermaid и строку «%% look» с ролями узлов, остальное здесь:
   цвет и значок по роли, заголовок узла крупнее пояснения, цепочки, развилки и сравнения карточками,
   направление и ширина под экран, показ по шагам. Правила: AUTHORING.md, раздел «Визуал».
   Исходник хранится отдельно от рисунка: смена темы и ширины рисует заново. */
(function () {
  'use strict';
  var D = window.LTDiagram, root = document.documentElement;
  var blocks = Array.from(document.querySelectorAll('pre code.language-mermaid, .language-mermaid pre code'));
  if (!blocks.length || !D) return;
  var NAMES = { user: 'кто просит', app: 'программа', data: 'данные и файлы', watch: 'кто следит' };
  var FRAMES = { loop: 'повтор', alt: 'если', opt: 'иногда', par: 'сразу', critical: 'важно', 'break': 'стоп' };  // рамки обмена сообщениями по-русски
  var HUE = { user: 'user', app: 'app', data: 'data', file: 'data', watch: 'watch' };

  function h(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function esc(s) { return String(s).replace(/&(?!#?\w+;)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function plain(s) { var t = document.createElement('textarea'); t.innerHTML = String(s).replace(/<\/?[a-z][^>]*>/gi, ' ').replace(/#(\d+);/g, '&#$1;').replace(/#(quot|amp|lt|gt);/g, '&$1;'); return t.value.replace(/\s+/g, ' ').trim(); }

  var figs = blocks.map(function (code, i) {
    var pre = code.closest('pre'), box = pre.closest('.highlighter-rouge') || pre, figure = h('figure', 'mermaid-viz');
    box.parentNode.insertBefore(figure, box); figure.appendChild(box);
    var src = code.textContent, type = (/^\s*(?:%%.*\n\s*)*([\w-]+)/.exec(src) || [])[1] || '', f = { i: i, source: src, figure: figure, original: box, type: type, look: D.look(src) };
    if (type === 'flowchart' || type === 'graph') {
      f.graph = D.parse(src);
      if (f.graph.fail) f.graph = null; else f.shape = D.shapeOf(f.graph);
    }
    if (type === 'stateDiagram-v2') { f.graph = D.states(src); if (f.graph.fail) f.graph = null; else f.shape = D.shapeOf(f.graph); }
    var view = f.view = h('div', 'mermaid-view'); figure.appendChild(view);
    return f;
  });

  /* ---------- Роли ---------- */
  function rolesOf(n) { var r = n.roles.slice(); if (!r.some(function (x) { return x !== 'main'; }) && n.shape === 'data') r.push('data'); if (n.shape === 'ask') r.push('ask'); return r; }
  function cls(n) { return rolesOf(n).map(function (r) { return 'r-' + r; }).join(' '); }
  function iconed(n) { return rolesOf(n).some(function (r) { return r !== 'main'; }); }

  // Подпись цвета: только при первой встрече роли на странице, чтобы не повторять под каждой схемой.
  var met = {};
  function legend(f) {
    var seen = [], all = f.graph ? f.graph.nodes.concat(f.graph.groups.map(function (g) { return { roles: g.roles, shape: 'box' }; })).map(rolesOf) : Object.keys(f.look.roles).map(function (k) { return f.look.roles[k]; });
    all.forEach(function (rs) { rs.forEach(function (r) { var k = HUE[r]; if (k && seen.indexOf(k) < 0) seen.push(k); }); });
    var fresh = seen.filter(function (k) { return !met[k]; }); if (!fresh.length) return;
    var box = h('figcaption', 'd-legend');
    Object.keys(NAMES).forEach(function (k) { if (seen.indexOf(k) < 0) return; met[k] = true; var s = h('span', 'r-' + k); s.appendChild(h('i', 'd-i')); s.appendChild(document.createTextNode(NAMES[k])); box.appendChild(s); });
    f.figure.appendChild(box);
  }

  /* ---------- Простые схемы карточками ---------- */
  function card(n, num) {
    var w = D.words(n.label), el = h('div', 'd-card ' + cls(n)), t = h('b', 'd-t');
    num = w.num || num;
    if (num) el.appendChild(h('span', 'd-num', num));
    if (iconed(n)) t.appendChild(h('i', 'd-i'));
    t.appendChild(document.createTextNode(plain(w.title))); var body = h('span', 'd-body'); body.appendChild(t);
    if (w.sub) body.appendChild(h('span', 'd-s', plain(w.sub)));
    el.appendChild(body); return el;
  }
  function link(e, down) {
    var a = h('span', 'd-arrow' + (down ? ' down' : '') + (/\./.test(e.kind) ? ' dotted' : '') + (e.both ? ' both' : '') + (/^(---|===|-\.+-)$/.test(e.kind) ? ' flat' : ''));
    if (e.label) a.appendChild(h('span', 'd-lbl', plain(e.label)));
    a.appendChild(h('i')); if (/x$/.test(e.kind)) a.classList.add('cut'); return a;
  }
  function chain(g, c, o) {
    var by = {}; g.nodes.forEach(function (n) { by[n.id] = n; });
    var el = h('ol', 'd-chain ' + (o.stack ? 'stack' : o.down ? 'down' : 'row'));
    if (o.cols) el.style.setProperty('--n', o.cols);
    var named = c.ids.some(function (id) { return D.words(by[id].label).num; });
    var flat = c.links.every(function (e) { return e && e.kind === '---'; });
    c.ids.forEach(function (id, k) {
      var li = h('li'); if (k && c.links[k - 1] && !o.stack) li.appendChild(link(c.links[k - 1], o.down));
      li.appendChild(card(by[id], !named && !flat && !o.stack && !o.lane && c.ids.length > 3 ? k + 1 : '')); if (o.cols && k % o.cols === 0) li.className = 'first'; el.appendChild(li);
    });
    if (c.back) {
      el.className += ' loop'; var at = c.ids.indexOf(c.back.to), b = h('li', 'd-back'); b.appendChild(h('i'));
      b.appendChild(document.createTextNode(c.ids.length === 2 ? 'обратно' + (c.back.label ? ': ' + plain(c.back.label) : '') : (c.back.label ? plain(c.back.label) + ': ' : '') + (at === 0 ? 'снова с начала' : 'снова к «' + plain(D.words(by[c.back.to].label).title) + '»'))); el.appendChild(b);
    }
    return el;
  }
  // Слово не рвём посередине: если карточке тесно, колонок становится меньше, потом всё идёт сверху вниз.
  function cards(f, width) { for (var tight = 0; tight < 3; tight++) { draw(f, width, tight); if (!Array.from(f.view.querySelectorAll('.d-card, .d-lbl')).some(function (e) { return e.scrollWidth > e.clientWidth + 1; }) && !Array.from(f.view.querySelectorAll('.row.loop')).some(broken)) return; } }
  function broken(el) { var li = el.querySelectorAll(':scope > li:not(.d-back)'); return !el.style.getPropertyValue('--n') && li[li.length - 1].offsetTop > li[0].offsetTop + 2; }
  function draw(f, width, tight) {
    var g = f.graph, s = f.shape, by = {}, out; g.nodes.forEach(function (n) { by[n.id] = n; });
    if (s.kind === 'chain' || s.kind === 'stack') {
      var long = g.edges.some(function (e) { return plain(e.label).length > 16; }), wordy = s.chain.ids.filter(function (id) { return plain(by[id].label).length > 60; }).length > 1;
      var n = s.chain.ids.length, named = g.edges.some(function (e) { return e.label; }), down = tight === 2 || width < 520 || long || wordy || (named && n > 3);
      // больше трёх шагов: ровная сетка, порядок держат номера
      out = chain(g, s.chain, { stack: s.kind === 'stack', down: down, cols: down || s.kind === 'stack' || n <= 3 ? 0 : n === 4 || tight ? 2 : 3 });
    } else if (s.kind === 'lanes') {
      out = h('div', 'd-lanes'); out.style.setProperty('--n', s.lanes.length);
      s.lanes.forEach(function (l) {
        var box = h('section', 'd-lane ' + l.group.roles.map(function (r) { return 'r-' + r; }).join(' ')), t = h('p', 'd-lane-t');
        if (l.group.roles.length) t.appendChild(h('i', 'd-i')); t.appendChild(document.createTextNode(plain(l.group.title))); box.appendChild(t);
        box.appendChild(chain(g, l.chain, { down: true, stack: l.chain.loose, lane: true })); out.appendChild(box);
      });
    } else {
      var inward = s.kind === 'fanin', kids = h('ul', 'd-kids'), wide = !tight && s.links.length <= 3 && width >= 520;
      out = h('div', 'd-fan ' + (inward ? 'in ' : '') + (wide ? 'wide' : 'tree')); out.style.setProperty('--n', s.links.length);
      s.links.forEach(function (e) { var li = h('li', /\./.test(e.kind) ? 'dotted' : ''); var no = /x$/.test(e.kind); if (e.label || no) li.appendChild(h('span', 'd-lbl' + (no ? ' no' : ''), (no ? '✕ ' : '') + plain(e.label))); li.appendChild(card(by[inward ? e.from : e.to])); kids.appendChild(li); });
      var hub = card(by[s.hub]); hub.classList.add('d-hub'); if (inward) { out.appendChild(kids); out.appendChild(hub); } else { out.appendChild(hub); out.appendChild(kids); }
    }
    f.view.replaceChildren(out);
  }

  /* ---------- Исходник для mermaid: роли, значки, вопрос скруглённым блоком вместо ромба ---------- */
  function build(f, dir, narrow) {
    var g = f.graph, home = {}, apart; g.nodes.forEach(function (n) { home[n.id] = n.group; });
    // Группы без общих стрелок dagre раскладывает с конца: объявляем их в обратном порядке, чтобы читались как в уроке.
    apart = g.groups.length > 1 && !g.toGroup && !g.edges.some(function (e) { return home[e.from] !== home[e.to]; });
    var out = ['flowchart ' + dir], done = {};
    function def(n) {
      var w = D.words(n.label), ask = n.shape === 'ask', open = ask || n.shape === 'pill' ? '(["' : '["', close = ask || n.shape === 'pill' ? '"])' : '"]';
      if (n.shape === 'dot') { out.push(n.id + "((\"<span class='d-s'>" + w.title + '</span>"))'); return; }
      var txt = "<span class='d-n'>" + (w.num ? "<span class='d-num'>" + w.num + '</span>' : '') + (iconed(n) ? "<i class='d-i'></i>" : '') + "<b class='d-t'>" + w.title + '</b></span>' + (w.sub ? "<span class='d-s'>" + w.sub + '</span>' : '');
      out.push(n.id + open + "<span class='" + cls(n) + " d-label'>" + txt + '</span>' + close);
    }
    function group(id) {
      g.nodes.filter(function (n) { return n.group === id; }).forEach(function (n) { done[n.id] = true; def(n); });
      (apart ? g.groups.slice().reverse() : g.groups).filter(function (x) { return x.parent === id; }).forEach(function (x) { out.push('subgraph ' + (/^[\p{L}\p{N}_-]+$/u.test(x.id) ? x.id + '["' + x.title + '"]' : '"' + x.title + '"')); if (x.dir) out.push('direction ' + (narrow ? 'TB' : x.dir)); group(x.id); out.push('end'); });
    }
    group(null);
    g.edges.forEach(function (e) {
      var yes = /^(да|нет)$/i.test(e.label) ? "<span class='d-yn " + (/^да$/i.test(e.label) ? 'yes' : 'no') + "'>" + e.label + '</span>' : e.label;
      out.push(e.from + ' ' + (e.both ? '<' : '') + (e.kind === '-.-x' ? '-.-x' : e.kind) + (e.label ? '|"' + yes + '"|' : '') + ' ' + e.to);
    });
    g.nodes.forEach(function (n) { var c = rolesOf(n); if (c.length) out.push('class ' + n.id + ' ' + c.map(function (r) { return 'r-' + r; }).join(',')); });
    g.groups.forEach(function (x) { if (x.roles.length && /^[\p{L}\p{N}_-]+$/u.test(x.id)) out.push('class ' + x.id + ' ' + x.roles.map(function (r) { return 'r-' + r; }).join(',')); });
    return out.join('\n');
  }
  function other(f) {
    var s = f.source;
    // mermaid рвёт длинные слова дефисом и не переносит заметку, в которой уже есть <br>: такие строки режем сами
    function cut(text, n) { return text.split(/<br\s*\/?>/i).map(function (x) { return x.trim().split(' ').reduce(function (a, w) { var z = a[a.length - 1]; if (z && (z + ' ' + w).length > n) a.push(w); else a[a.length - 1] = z ? z + ' ' + w : w; return a; }, ['']).join('<br>'); }).join('<br>'); }
    if (f.type === 'sequenceDiagram') s = s.replace(/^(\s*(?:participant|actor)\s+\S+\s+as\s+)(.*<br.*)$/gim, function (_, a, b) { return a + cut(b, 22); });
    if (f.type === 'sequenceDiagram') s = s.split('\n').map(function (l) {
      var m = /^(\s*Note [^:]*:)\s*(.*)$/i.exec(l); if (m) return /<br/i.test(m[2]) ? m[1] + ' nowrap:' + cut(m[2], 30) : l;
      m = /^(\s*\S+?\s*-{1,2}(?:>>|>|x|\))[^:]*:)\s*(.*)$/.exec(l); return m && m[2].split(/\s/).some(function (w) { return w.length > 15; }) ? m[1] + ' nowrap:' + cut(m[2], 24) : l;
    }).join('\n');
    if (f.type === 'sequenceDiagram' && !/^\s*\S.*?-{1,2}(?:>>|\)|x)[^:]*:\s*\d+[.)]/m.test(s) && !/^\s*autonumber/m.test(s) && (s.match(/^\s*\S.*?-{1,2}(?:>>|\)|x)/gm) || []).length > 2) s = s.replace(/^(\s*sequenceDiagram.*)$/m, '$1\n    autonumber');
    return s;
  }

  var mermaid, pending = false, busy = false, seq = 0;
  function setup(o) {
    var st = getComputedStyle(figs[0].figure), c = function (n) { return st.getPropertyValue(n).trim(); }, dark = root.dataset.theme !== 'light';
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', theme: 'base',
      themeVariables: {
        darkMode: dark, fontSize: '15px', fontFamily: getComputedStyle(document.body).fontFamily,
        primaryColor: c('--bg-2'), primaryTextColor: c('--text'), primaryBorderColor: c('--edge'), lineColor: c('--muted'),
        secondaryColor: c('--bg-2'), tertiaryColor: c('--bg'), background: c('--bg-code'), mainBkg: c('--bg-2'), textColor: c('--text'), nodeTextColor: c('--text'),
        edgeLabelBackground: c('--bg-code'), clusterBkg: c('--bg'), clusterBorder: c('--line'), titleColor: c('--text'),
        actorBkg: c('--bg-2'), actorBorder: c('--edge'), actorTextColor: c('--text'), actorLineColor: c('--line'), signalColor: c('--text'), signalTextColor: c('--text'),
        labelBoxBkgColor: c('--bg-2'), labelBoxBorderColor: c('--edge'), labelTextColor: c('--text'), loopTextColor: c('--muted'),
        noteBkgColor: c('--bg'), noteTextColor: c('--muted'), noteBorderColor: c('--line'), activationBkgColor: c('--bg'), activationBorderColor: c('--accent'), sequenceNumberColor: c('--bg-code'),
        pie1: c('--blue'), pie2: c('--accent'), pie3: c('--violet'), pie4: c('--teal'), pieStrokeColor: c('--bg-code'), pieSectionTextColor: c('--bg'), pieOuterStrokeColor: c('--line'), pieTitleTextColor: c('--text'), pieLegendTextColor: c('--text'),
        xyChart: { backgroundColor: 'transparent', plotColorPalette: [c('--accent'), c('--blue'), c('--violet')].join(','), titleColor: c('--text'), xAxisLabelColor: c('--muted'), yAxisLabelColor: c('--muted'), xAxisTitleColor: c('--muted'), yAxisTitleColor: c('--muted'), xAxisLineColor: c('--line'), yAxisLineColor: c('--line'), xAxisTickColor: c('--line'), yAxisTickColor: c('--line') }
      },
      themeCSS: '.flowchart-link, .messageLine0, .messageLine1, .transition { stroke-width: 1.8px; }',
      flowchart: { useMaxWidth: false, htmlLabels: true, padding: o.tiny ? 8 : 12, nodeSpacing: o.tiny ? 12 : o.near ? 22 : 34, rankSpacing: o.near ? 34 : 42, wrappingWidth: o.wrap || 200, curve: 'basis', subGraphTitleMargin: { top: 2, bottom: o.deep ? 24 : 4 } },
      state: { useMaxWidth: false, nodeSpacing: 40, rankSpacing: 44 },
      sequence: { useMaxWidth: false, wrapPadding: 4, diagramMarginX: 14, diagramMarginY: 6, actorMargin: o.near ? 28 : 56, width: Math.max(o.near ? 118 : 140, o.actor || 0), height: o.tall ? 74 : 44, boxMargin: 8, labelBoxWidth: 70, messageMargin: 34, noteMargin: 10, mirrorActors: false, wrap: true }
    });
  }
  async function paint(src, o) {
    setup(o); var r = await mermaid.render('lt-mermaid-' + (++seq), src), t = document.createElement('div'); t.innerHTML = r.svg;
    var svg = t.querySelector('svg'), vb = svg.viewBox.baseVal; vb.height += 8; return { svg: svg, w: vb.width || 600, h: vb.height || 300 };
  }
  // мельче этого не сжимаем, дальше прокрутка
  function least(avail) { return avail < 520 ? 0.72 : 0.76; }
  function cost(p, avail) { var k = Math.min(1, avail / p.w), low = least(avail); return p.h * Math.max(k, low) + (1 - k) * 900 + (k < low ? 4000 * (low - k) + 1500 : 0); }
  // Пробуем направления и ширину узлов, берём то, что помещается без прокрутки и не слишком высокое.
  async function graph(f, avail) {
    var tries, best = null, i;
    if (f.graph) {
      var d = f.graph.dir, turn = /^(LR|RL)$/.test(d) ? 'TD' : 'LR';
      tries = avail < 520 ? [['TD', { wrap: 160, near: true }], ['TD', { wrap: 120, near: true }], ['LR', { wrap: 110, near: true }], ['TD', { wrap: 100, near: true, tiny: true }]] : [[d, {}], [turn, {}], [d, { wrap: 140, near: true }], [turn, { wrap: 140, near: true }], ['TD', { wrap: 110, near: true }], ['TD', { wrap: 100, near: true, tiny: true }]];
    } else tries = avail < 520 ? [['', { near: true }]] : [['', {}], ['', { near: true }]];
    var deep = f.graph && f.graph.groups.some(function (g) { return /<br/i.test(g.title) || plain(g.title).length > 28; });
    var names = (other(f).match(/^\s*(?:participant|actor)\s+\S+\s+as\s+.*$/gim) || []).map(function (x) { return x.replace(/^.*?\s+as\s+/i, '').split(/<br\s*\/?>/i); });
    var wide = Math.max.apply(null, [0].concat([].concat.apply([], names).map(function (x) { return Math.min(210, x.length * 7.7 + 16); }))), tall = names.some(function (x) { return x.length > 2; });
    for (i = 0; i < tries.length; i++) {
      tries[i][1].deep = deep; tries[i][1].actor = wide; tries[i][1].tall = tall;
      var p = await paint(f.graph ? build(f, tries[i][0], avail < 520) : other(f), tries[i][1]); p.cost = cost(p, avail);
      if (!best || p.cost < best.cost - 20) best = p;
      if (best.w <= avail && (best.h <= 460 || !f.graph)) break;
    }
    if (f.type === 'sequenceDiagram' && best.w * 0.86 > avail && talk(f)) return;
    if (f.graph && avail < 520 && best.w * least(avail) > avail + 1) { trail(f); return; }
    var svg = best.svg, set = function (k, v) { svg.style.setProperty(k, v, 'important'); };
    var w = Math.round(best.w <= avail ? best.w : Math.max(avail, best.w * least(avail)));
    set('width', w + 'px'); set('max-width', 'none'); set('height', 'auto'); set('margin', '0 auto');
    svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Схема: ' + spoken(f));
    f.view.replaceChildren(svg); f.view.classList.toggle('scrolls', w > avail + 1);
    if (f.type === 'sequenceDiagram') { actors(f, svg); svg.querySelectorAll('.labelText').forEach(function (e) { e.textContent = FRAMES[e.textContent.trim()] || e.textContent; }); }
    svg.querySelectorAll('[class*="r-"]').forEach(function (e) { var c = e.getAttribute('class'); if (c.indexOf(',') > 0) e.setAttribute('class', c.replace(/,/g, ' ')); });
    drawIcons(svg);
    apart(svg);
    lines(f, svg);
    steps(f, svg);
  }
  // Safari теряет место у значка с маской внутри foreignObject: все значки схемы оказываются в углу. Внутри svg рисуем их обычным контуром.
  function drawIcons(svg) {
    svg.querySelectorAll('i.d-i').forEach(function (i) {
      var m = /url\((["']?)data:image\/svg\+xml,([\s\S]*)\1\)/.exec(getComputedStyle(i).getPropertyValue('--i').trim()); if (!m) return;
      var t = document.createElement('div'); t.innerHTML = decodeURIComponent(m[2].replace(/\\(["'])/g, '$1')); var s = t.firstElementChild; if (!s) return;
      s.setAttribute('class', 'd-i-svg'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('aria-hidden', 'true'); i.replaceWith(s);
    });
  }
  // Подписи встречных стрелок mermaid иногда кладёт друг на друга: раздвигаем туда, куда ближе.
  function apart(svg) {
    var vb = svg.viewBox.baseVal, L = Array.from(svg.querySelectorAll('.edgeLabels > .edgeLabel')).map(function (g) {
      var o = g.querySelector('foreignObject'), m = /translate\(\s*(-?[\d.]+)[ ,]+(-?[\d.]+)/.exec(g.getAttribute('transform') || ''); if (!o || !m || !o.textContent.trim()) return null;
      return { g: g, x: +m[1], y: +m[2], w: +o.getAttribute('width') / 2 + 3, h: +o.getAttribute('height') / 2 };
    }).filter(Boolean);
    for (var pass = 0; pass < 6; pass++) for (var i = 0; i < L.length; i++) for (var j = i + 1; j < L.length; j++) {
      var a = L[i], b = L[j], dx = a.w + b.w - Math.abs(a.x - b.x), dy = a.h + b.h - Math.abs(a.y - b.y); if (dx <= 0.5 || dy <= 0.5) continue;
      if (dx <= dy * 1.6) { var sx = a.x <= b.x ? dx / 2 : -dx / 2; a.x -= sx; b.x += sx; } else { var sy = a.y <= b.y ? dy / 2 : -dy / 2; a.y -= sy; b.y += sy; }
      [a, b].forEach(function (l) { l.x = Math.max(vb.x + l.w, Math.min(vb.x + vb.width - l.w, l.x)); l.moved = true; });
    }
    L.forEach(function (l) { if (l.moved) l.g.setAttribute('transform', 'translate(' + l.x + ',' + l.y + ')'); });
  }
  // Схема шире телефона: вместо прокрутки вбок список «откуда → куда».
  function trail(f) {
    var g = f.graph, by = {}, list = h('ol', 'd-talk'), group = null, titles = {}; g.nodes.concat(g.groups).forEach(function (n) { by[n.id] = n; }); g.groups.forEach(function (x) { titles[x.id] = plain(x.title); });
    function mark(el, roles) { (roles || []).forEach(function (r) { el.classList.add('r-' + r); }); return el; }
    function chip(n) { var c = mark(h('span', 'd-chip'), n.roles); if ((n.roles || []).some(function (r) { return r !== 'main'; })) c.appendChild(h('i', 'd-i')); c.appendChild(document.createTextNode(plain(n.title || D.words(n.label).title))); return c; }
    g.nodes.concat(g.groups).forEach(function (n) {
      var out = g.edges.map(function (e, i) { return { e: e, roles: f.look.roles['#' + (i + 1)] }; }).filter(function (x) { return x.e.from === n.id; }), sub = n.label ? plain(D.words(n.label).sub || '') : ''; if (!out.length && !sub) return;
      if ((n.group || null) !== group) { group = n.group || null; if (titles[group] || list.children.length) list.appendChild(h('li', 'd-when', titles[group] || 'Вне групп')); }
      var li = h('li', 'd-msg'), top = h('span', 'd-who'); top.appendChild(chip(n)); li.appendChild(top); if (sub) li.appendChild(h('span', 'd-sub', sub));
      out.forEach(function (x) { var row = mark(h('span', 'd-who d-hop'), x.roles); row.appendChild(h('span', 'd-to', x.e.both ? '↔' : /x$/.test(x.e.kind) ? '✕' : /^(---|===|-\.+-)$/.test(x.e.kind) ? '—' : '→')); if (x.e.label) row.appendChild(h('b', '', plain(x.e.label))); row.appendChild(chip(by[x.e.to])); li.appendChild(row); });
      list.appendChild(li);
    });
    var old = f.figure.querySelector('.d-steps'); if (old) old.remove();
    f.view.classList.remove('scrolls'); f.view.replaceChildren(list);
  }
  // На узком экране обмен сообщениями читается списком: кто, кому, что.
  function talk(f) {
    var who = {}, list = h('ol', 'd-talk'), n = 0, ok = true;
    function chip(id) { var c = h('span', 'd-chip ' + (f.look.roles[id] || []).map(function (r) { return 'r-' + r; }).join(' ')); if ((f.look.roles[id] || []).some(function (r) { return r !== 'main'; })) c.appendChild(h('i', 'd-i')); c.appendChild(document.createTextNode(plain((who[id] || id).split(/<br/i)[0]))); return c; }
    f.source.split('\n').slice(1).forEach(function (raw) {
      var s = raw.trim(), m; if (!s || /^(%%|autonumber|end\b|activate|deactivate|rect\b|box\b)/.test(s) || !ok) return;
      if ((m = /^(?:participant|actor)\s+(\S+)(?:\s+as\s+(.*))?$/.exec(s))) { who[m[1]] = m[2] || m[1]; return; }
      if ((m = /^(loop|alt|else|opt|par|and|critical|break)\s*(.*)$/.exec(s))) { list.appendChild(h('li', 'd-when', { loop: 'Повторяется: ', alt: 'Если ', 'else': 'Иначе: ', opt: 'Может быть: ' }[m[1]] ? { loop: 'Повторяется: ', alt: 'Если: ', 'else': 'Иначе: ', opt: 'Может быть: ' }[m[1]] + plain(m[2]) : plain(m[2]))); return; }
      if ((m = /^Note\s+(?:over|left of|right of)\s+[^:]+:\s*(.*)$/i.exec(s))) { list.appendChild(h('li', 'd-note', plain(m[1].replace(/([.:;,])\s*<br\s*\/?>/gi, '$1 ').replace(/<br\s*\/?>/gi, '; ')))); return; }
      m = /^(\S+?)\s*(-{1,2})(>>|>|x|\))[+-]?\s*([^\s:]+)\s*:\s*(.*)$/.exec(s); if (!m) { ok = false; return; }
      n++; var rs = (f.look.roles['#' + n] || []).map(function (r) { return 'r-' + r; }).join(' '), li = h('li', 'd-msg ' + rs), top = h('span', 'd-who');
      top.appendChild(h('span', 'd-num', n)); top.appendChild(chip(m[1])); if (m[4] !== m[1]) { top.appendChild(h('span', 'd-to', m[3] === 'x' ? '✕' : '→')); top.appendChild(chip(m[4])); }
      li.appendChild(top); li.appendChild(h('span', 'd-what', plain(m[5].replace(/^\d+[.)]\s*/, '')))); list.appendChild(li);
    });
    if (!ok || !n) return false;
    // адреса и пояснения участников, которые на широком экране стоят в их рамках
    Object.keys(who).reverse().forEach(function (id) { var rest = who[id].split(/<br\s*\/?>/i).slice(1).join(' '); if (!rest) return; var li = h('li', 'd-who'); li.appendChild(chip(id)); li.appendChild(h('span', 'd-sub', plain(rest))); list.prepend(li); });
    var old = f.figure.querySelector('.d-steps'); if (old) old.remove();
    f.view.classList.remove('scrolls'); f.view.replaceChildren(list); return true;
  }
  function spoken(f) {
    if (!f.graph) return f.source.replace(/^\s*%%.*$/gm, '').trim();
    var by = {}; f.graph.nodes.forEach(function (n) { by[n.id] = plain(n.label); });
    return f.graph.edges.map(function (e) { return (by[e.from] || e.from) + (e.label ? ', ' + plain(e.label) : '') + ' → ' + (by[e.to] || e.to); }).join('; ');
  }
  // «bad: #4» красит четвёртую стрелку вместе с подписью
  function lines(f, svg) {
    var seqs = f.type === 'sequenceDiagram', line = svg.querySelectorAll(seqs ? '.messageLine0, .messageLine1' : '.edgePaths > path, .edgePaths > g'), label = svg.querySelectorAll('.edgeLabels > g'), said = seqs ? messages(svg) : null;
    Object.keys(f.look.roles).forEach(function (k) {
      if (k.charAt(0) !== '#') return; var i = +k.slice(1) - 1; if (!line[i]) return;
      (said ? said[i] : [line[i], label[i]]).forEach(function (e) { if (e) f.look.roles[k].forEach(function (r) { e.classList.add('r-' + r); }); });
    });
  }
  function actors(f, svg) {
    svg.querySelectorAll('rect.actor, .actor-man').forEach(function (r) { var id = r.getAttribute('name'); (f.look.roles[id] || []).forEach(function (x) { r.classList.add('r-' + x); }); });
  }

  /* ---------- По шагам: новичок открывает схему по одной стрелке ---------- */
  // Стрелка с подписью и номером. Длинную подпись mermaid режет на несколько text: каждая строка относится к ближайшей стрелке ниже.
  function messages(svg) {
    var l = Array.from(svg.querySelectorAll('.messageLine0, .messageLine1')), g = l.map(function (e) { return [e]; }), y = l.map(function (e) { return e.getBBox().y; });
    svg.querySelectorAll('.messageText').forEach(function (e) { var ty = +e.getAttribute('y'), k = y.findIndex(function (v) { return v >= ty - 1; }); g[k < 0 ? g.length - 1 : k].push(e); });
    svg.querySelectorAll('.sequenceNumber').forEach(function (e, k) { if (g[k]) g[k].push(e); });
    return g;
  }
  function parts(f, svg) {
    var list = [];
    if (f.type === 'sequenceDiagram') {
      var groups = messages(svg);
      return groups.length > 3 ? groups.map(function (g) { return { on: g, say: '' }; }) : list;
    }
    if (!f.graph || f.graph.nodes.length < 5 || f.graph.edges.length < 4) return list;
    var node = {}, label = Array.from(svg.querySelectorAll('.edgeLabels > g')), edge = Array.from(svg.querySelectorAll('.edgePaths > path, .edgePaths > g')), by = {};
    f.graph.nodes.forEach(function (n) { by[n.id] = n; });
    svg.querySelectorAll('g.node').forEach(function (e) { var m = /flowchart-(.+)-\d+$/.exec(e.id); if (m) node[m[1]] = e; });
    if (edge.length !== f.graph.edges.length) return list;
    f.graph.edges.forEach(function (e, k) { list.push({ on: [node[e.from], edge[k], label[k], node[e.to]].filter(Boolean) }); });
    return list;
  }
  function steps(f, svg) {
    var old = f.figure.querySelector('.d-steps'); if (old) old.remove();
    var list; svg.style.visibility = ''; try { list = parts(f, svg); } catch (e) { list = []; } if (!list.length) return;
    var bar = h('div', 'd-steps'), play = h('button', '', '▶ По шагам'), prev = h('button', '', '←'), next = h('button', '', '→'), at = h('span', 'd-at'), all = h('button', '', 'Вся схема'), k = -1, every = [];
    list.forEach(function (s) { s.on.forEach(function (e) { if (every.indexOf(e) < 0) every.push(e); }); });
    [play, prev, next, all].forEach(function (b) { b.type = 'button'; }); prev.setAttribute('aria-label', 'Предыдущий шаг'); next.setAttribute('aria-label', 'Следующий шаг'); at.setAttribute('aria-live', 'polite');
    function show() {
      var on = k >= 0; svg.classList.toggle('stepping', on);
      every.forEach(function (e) { e.classList.remove('seen', 'now'); });
      if (on) list.slice(0, k + 1).forEach(function (s, j) { s.on.forEach(function (e) { e.classList.add(j === k ? 'now' : 'seen'); }); });
      play.hidden = on; prev.hidden = next.hidden = all.hidden = at.hidden = !on; prev.disabled = k <= 0; next.disabled = k >= list.length - 1; at.textContent = on ? (k + 1) + ' из ' + list.length : '';
    }
    play.addEventListener('click', function () { k = 0; show(); next.focus(); }); prev.addEventListener('click', function () { k--; show(); if (prev.disabled) next.focus(); }); next.addEventListener('click', function () { k++; show(); if (next.disabled) prev.focus(); }); all.addEventListener('click', function () { k = -1; show(); play.focus(); });
    [play, prev, at, next, all].forEach(function (e) { bar.appendChild(e); }); show(); f.view.after(bar);
    f.whole = function () { k = -1; show(); };
  }

  /* ---------- Порядок отрисовки ---------- */
  function simple(f) { return f.shape && f.shape.kind !== 'graph'; }
  function fail(f, text) {
    f.original.hidden = false; f.view.replaceChildren(); var bar = f.figure.querySelector('.d-steps'); if (bar) bar.remove(); f.whole = null;
    if (!f.figure.querySelector('.viz-error')) f.figure.prepend(h('figcaption', 'viz-error', text));
  }
  function done(f) { f.original.hidden = true; f.figure.dataset.done = f.shape ? f.shape.kind : 'graph'; var e = f.figure.querySelector('.viz-error'); if (e) e.remove(); }
  // Внутри закрытого «Подробнее» ширины нет: берём её у видимого предка, после раскрытия сверяем.
  function width(f) {
    var w = f.view.clientWidth || f.figure.clientWidth - 32, p = f.figure;
    if (w <= 0) { while (p.parentElement && !p.clientWidth) p = p.parentElement; w = p.clientWidth - 60; }
    return (f.drawn = Math.floor(w - 10));
  }
  function easy() { figs.filter(simple).forEach(function (f) { cards(f, width(f)); done(f); }); }
  async function render() {
    pending = true; if (busy || !mermaid) return; busy = true;
    try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (e) {}
    while (pending) {
      pending = false;
      for (var i = 0; i < figs.length; i++) {
        var f = figs[i]; if (simple(f)) continue;
        try { await graph(f, width(f)); done(f); } catch (e) {
          document.querySelectorAll('body > [id^="dlt-mermaid"]').forEach(function (x) { x.remove(); });
          fail(f, 'Не удалось нарисовать схему. Ниже её исходник.'); console.warn('Схема ' + (i + 1) + ':', e);
        }
        if (pending) break;
      }
    }
    busy = false;
  }
  figs.forEach(legend); easy();
  if (figs.every(simple)) return watch();
  import('https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.esm.min.mjs')
    .then(function (m) { mermaid = m.default; render(); })
    .catch(function (e) { figs.forEach(function (f) { if (!simple(f)) fail(f, 'Схема не загрузилась. Ниже её исходник.'); }); console.warn('Mermaid CDN:', e); });
  watch();
  function watch() {
    var last = figs[0].figure.clientWidth, t = 0;
    addEventListener('resize', function () { clearTimeout(t); t = setTimeout(function () { var w = figs[0].figure.clientWidth; if (Math.abs(w - last) < 24) return; last = w; easy(); render(); }, 200); });
    addEventListener('beforeprint', function () { figs.forEach(function (f) { if (f.whole) f.whole(); }); });
    document.addEventListener('toggle', function (e) {
      var off = e.target.open && figs.filter(function (f) { return e.target.contains(f.figure) && f.view.clientWidth && Math.abs(f.view.clientWidth - 10 - f.drawn) > 24; }); if (!off || !off.length) return;
      off.filter(simple).forEach(function (f) { cards(f, width(f)); }); if (!off.every(simple)) render();
    }, true);
    new MutationObserver(function () { render(); }).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  }
})();
