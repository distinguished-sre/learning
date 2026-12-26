/* Разбор flowchart из уроков: узлы, стрелки, группы и строка «%% look».
   Понимает только то, что встречается в курсах; незнакомое вернёт null, и схему нарисует сам mermaid.
   Без DOM, поэтому проверяется в node (tools/diagram.test.mjs). */
(function (root, make) { if (typeof module === 'object' && module.exports) module.exports = make(); else root.LTDiagram = make(); })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var ROLES = ['user', 'net', 'app', 'data', 'file', 'cmd', 'watch', 'time', 'ok', 'warn', 'bad', 'main'];
  // сначала длинные скобки, иначе [( разберётся как [
  var SHAPES = [['([', '])', 'pill'], ['[(', ')]', 'data'], ['((', '))', 'dot'], ['{{', '}}', 'ask'], ['[/', '/]', 'box'], ['{', '}', 'ask'], ['[', ']', 'box'], ['(', ')', 'box'], ['>', ']', 'box']];

  // «%% look user: A B | bad: C | main: B | view: stack»
  function look(src) {
    var out = { roles: {}, view: '', bad: [] };
    (src.match(/^\s*%% look .*$/gm) || []).forEach(function (line) {
      line.replace(/^\s*%% look /, '').split('|').forEach(function (part) {
        var m = /^\s*([a-z]+)\s*:\s*(.*?)\s*$/.exec(part);
        if (!m) { out.bad.push(part.trim()); return; }
        if (m[1] === 'view') { out.view = m[2]; return; }
        if (ROLES.indexOf(m[1]) < 0) { out.bad.push(m[1]); return; }
        m[2].split(/\s+/).filter(Boolean).forEach(function (id) { (out.roles[id] = out.roles[id] || []).push(m[1]); });
      });
    });
    return out;
  }

  function parse(src) {
    var lines = src.split('\n'), dir = '', nodes = {}, order = [], edges = [], groups = [], stack = [], fail = false;
    function touch(id) {
      if (!nodes[id]) { nodes[id] = { id: id, label: id, shape: 'box', group: null }; order.push(id); }
      if (stack.length && !nodes[id].group) nodes[id].group = stack[stack.length - 1].id;
      return nodes[id];
    }
    function take(s) {  // один узел в начале строки
      var m = /^\s*([\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*)/u.exec(s); if (!m) return null;
      var id = m[1], rest = s.slice(m[0].length), n = touch(id);
      for (var i = 0; i < SHAPES.length; i++) {
        var a = SHAPES[i][0], b = SHAPES[i][1]; if (rest.indexOf(a) !== 0) continue;
        var body = rest.slice(a.length), q = /^\s*"([^"]*)"\s*/.exec(body), end;
        if (q) { if (body.slice(q[0].length).indexOf(b) !== 0) continue; n.label = q[1]; rest = body.slice(q[0].length + b.length); }
        else { end = body.indexOf(b); if (end < 0) continue; n.label = body.slice(0, end).trim(); rest = body.slice(end + b.length); }
        n.shape = SHAPES[i][2]; break;
      }
      rest = rest.replace(/^:::([\w-]+)/, ''); return { id: id, rest: rest };
    }
    function bunch(s) {
      var ids = [], t = take(s); if (!t) return null; ids.push(t.id);
      while (/^\s*&/.test(t.rest)) { t = take(t.rest.replace(/^\s*&/, '')); if (!t) return null; ids.push(t.id); }
      return { ids: ids, rest: t.rest };
    }
    function arrow(s) {
      var m = /^\s*(<?)(-\.+-x|-\.+->?|-->|--x|---|==>|===|--o)\s*(?:\|\s*"?([^"|]*)"?\s*\|)?/.exec(s);
      if (m) return { both: !!m[1], kind: m[2], label: (m[3] || '').trim(), rest: s.slice(m[0].length) };
      m = /^\s*(--|==|-\.)\s+"?([^"]+?)"?\s+(-->|---|==>|\.->|\.-)/.exec(s);
      if (m) return { both: false, kind: m[1] === '-.' ? '-.->' : m[3], label: m[2].trim(), rest: s.slice(m[0].length) };
      return null;
    }
    lines.forEach(function (raw) {
      var s = raw.replace(/;\s*$/, '').trim(), m; if (!s || /^%%/.test(s) || fail) return;
      if ((m = /^(?:flowchart|graph)\s+(\w\w)$/.exec(s))) { dir = m[1] === 'TB' ? 'TD' : m[1]; return; }
      if (/^(classDef|class|style|linkStyle|click)\b/.test(s)) return;
      if ((m = /^subgraph\s+(.*)$/.exec(s))) {
        var g = /^([\p{L}\p{N}_-]+)\s*\[\s*(?:"([^"]*)"|([^"\]]*))\s*\]$/u.exec(m[1]), t = m[1].replace(/^"|"$/g, '');
        var it = { id: g ? g[1] : t, title: g ? g[2] || g[3] || '' : t, parent: stack.length ? stack[stack.length - 1].id : null, dir: '' };
        groups.push(it); stack.push(it); return;
      }
      if (s === 'end') { stack.pop(); return; }
      if ((m = /^direction\s+(\w\w)$/.exec(s))) { if (stack.length) stack[stack.length - 1].dir = m[1]; return; }
      var a = bunch(s); if (!a) { fail = s; return; }
      while (a.rest.trim()) {
        var ar = arrow(a.rest); if (!ar) { fail = s; return; }
        var b = bunch(ar.rest); if (!b) { fail = s; return; }
        a.ids.forEach(function (x) { b.ids.forEach(function (y) { edges.push({ from: x, to: y, label: ar.label, kind: ar.kind, both: ar.both }); }); });
        a = b;
      }
    });
    if (fail || !dir) return { fail: fail || 'нет направления' };
    // имя группы на конце стрелки это не узел
    var gid = {}; groups.forEach(function (g) { gid[g.id] = g; });
    order = order.filter(function (id) { return !gid[id]; });
    var l = look(src);
    return { dir: dir, nodes: order.map(function (id) { nodes[id].roles = l.roles[id] || []; return nodes[id]; }), edges: edges, groups: groups.map(function (g) { g.roles = l.roles[g.id] || []; return g; }), look: l, toGroup: edges.some(function (e) { return gid[e.from] || gid[e.to]; }) };
  }

  // Состояния рисуются тем же графом: состояние это узел, переход это стрелка с подписью.
  function states(src) {
    var nodes = {}, order = [], edges = [], fail = '', dir = 'TD', l = look(src);
    function touch(id) { if (!nodes[id]) { nodes[id] = { id: id, label: id, shape: 'box', group: null, roles: l.roles[id] || [] }; order.push(id); } return id; }
    src.split('\n').forEach(function (raw) {
      var s = raw.trim(), m; if (!s || /^(%%|stateDiagram)/.test(s) || fail) return;
      if ((m = /^direction\s+(\w\w)$/.exec(s))) { dir = m[1] === 'TB' ? 'TD' : m[1]; return; }
      if ((m = /^state\s+"([^"]+)"\s+as\s+([\p{L}\p{N}_]+)$/u.exec(s))) { nodes[touch(m[2])].label = m[1]; return; }
      if ((m = /^(\[\*\]|[\p{L}\p{N}_]+)\s*-->\s*(\[\*\]|[\p{L}\p{N}_]+)\s*(?::\s*(.*))?$/u.exec(s))) {
        var a = m[1] === '[*]' ? 'dStart' : m[1], b = m[2] === '[*]' ? 'dEnd' : m[2]; touch(a); touch(b);
        edges.push({ from: a, to: b, label: (m[3] || '').trim(), kind: '-->', both: false }); return;
      }
      if ((m = /^note\s+(?:right|left)\s+of\s+([\p{L}\p{N}_]+)\s*:\s*(.+)$/iu.exec(s))) { nodes[touch(m[1])].label += '<br>' + m[2].trim(); return; }
      if ((m = /^([\p{L}\p{N}_]+)\s*:\s*(.+)$/u.exec(s))) { nodes[touch(m[1])].label = m[2].trim(); return; }
      fail = s;
    });
    if (fail) return { fail: fail };
    if (nodes.dStart) { nodes.dStart.label = 'начало'; nodes.dStart.shape = 'dot'; } if (nodes.dEnd) { nodes.dEnd.label = 'конец'; nodes.dEnd.shape = 'dot'; }
    return { dir: dir, nodes: order.map(function (id) { return nodes[id]; }), edges: edges, groups: [], look: l, toGroup: false };
  }

  // Порядок узлов, если они идут строго друг за другом; back: стрелка из конца назад.
  function chainOf(nodes, edges) {
    var ins = {}, outs = {}, ids = nodes.map(function (n) { return n.id; });
    if (ids.length < 2) return ids.length === 1 && !edges.length ? { ids: ids, links: [], back: null } : null;
    var back = null, list = edges;
    if (edges.length === ids.length) {
      // цикл: убираем одну стрелку, которая ведёт назад
      for (var i = edges.length - 1; i >= 0 && !back; i--) {
        var rest = edges.filter(function (_, k) { return k !== i; }), c = chainOf(nodes, rest);
        if (c && ids.indexOf(edges[i].to) < ids.indexOf(edges[i].from) && c.ids[c.ids.length - 1] === edges[i].from) { c.back = edges[i]; return c; }
      }
      return null;
    }
    if (edges.length !== ids.length - 1) return null;
    for (var j = 0; j < list.length; j++) { var e = list[j]; if (outs[e.from] || ins[e.to]) return null; outs[e.from] = e; ins[e.to] = e; }
    var at = ids.filter(function (id) { return !ins[id]; }); if (at.length !== 1) return null;
    var seq = [at[0]], links = [], cur = at[0];
    while (outs[cur]) { links.push(outs[cur]); cur = outs[cur].to; seq.push(cur); }
    return seq.length === ids.length ? { ids: seq, links: links, back: null } : null;
  }

  // Форма схемы решает, чем её рисовать.
  function shapeOf(g) {
    var N = g.nodes, E = g.edges; if (g.look.view === 'graph') return { kind: 'graph' };
    if (N.some(function (n) { return n.shape === 'ask'; })) return { kind: 'graph' };
    if (!g.groups.length) {
      var c = chainOf(N, E); if (c) return { kind: g.look.view === 'stack' ? 'stack' : 'chain', chain: c };
      if (!E.some(function (e) { return e.both; }) && N.length >= 3 && N.length <= 9 && E.length === N.length - 1) {
        var root = E[0].from, leaf = E[0].to;
        if (E.every(function (e) { return e.from === root; })) return { kind: 'fan', hub: root, links: E };
        if (E.every(function (e) { return e.to === leaf; })) return { kind: 'fanin', hub: leaf, links: E };
      }
      return { kind: 'graph' };
    }
    if (g.toGroup || g.groups.some(function (x) { return x.parent; }) || N.some(function (n) { return !n.group; })) return { kind: 'graph' };
    var by = {}; N.forEach(function (n) { by[n.id] = n.group; });
    if (E.some(function (e) { return by[e.from] !== by[e.to]; })) return { kind: 'graph' };
    var lanes = g.groups.map(function (x) {
      var nn = N.filter(function (n) { return n.group === x.id; }), ee = E.filter(function (e) { return by[e.from] === x.id; });
      return { group: x, chain: nn.length && !ee.length ? { ids: nn.map(function (n) { return n.id; }), links: [], back: null, loose: true } : chainOf(nn, ee) };
    });
    return lanes.every(function (l) { return l.chain; }) ? { kind: 'lanes', lanes: lanes } : { kind: 'graph' };
  }
  // «Заголовок<br>пояснение» и номер шага впереди: «1. Собрать»
  function words(label) {
    var p = label.split(/<br\s*\/?>/i).map(function (s) { return s.trim(); }).filter(Boolean), num = '', m = /^(\d{1,2})[.)]\s+(.+)$/.exec(p[0] || '');
    if (m) { num = m[1]; p[0] = m[2]; }
    return { num: num, title: p[0] || '', sub: p.slice(1).join(' ') };
  }
  return { parse: parse, states: states, shapeOf: shapeOf, words: words, look: look, ROLES: ROLES };
});
