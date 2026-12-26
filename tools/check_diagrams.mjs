// Схемы mermaid в уроках: у каждой есть строка «%% look», роли и узлы в ней настоящие, схема не перегружена.
// Запуск из корня: node tools/check_diagrams.mjs [кусок пути ...]; --list печатает схемы вместо проверки.
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
const D = createRequire(import.meta.url)('../assets/js/diagram-parse.js');
const args = process.argv.slice(2), only = args.filter(a => !a.startsWith('--'));
export const LIMIT = { nodes: 9, title: 34, sub: 60, edge: 34, messages: 10, actors: 5 };
const clean = s => s.replace(/<[^>]+>/g, ' ').replace(/&#?\w+;/g, '·').replace(/\s+/g, ' ').trim();

export function check(src) {
  const bad = [], type = (/^\s*(?:%%.*\n\s*)*([\w-]+)/.exec(src) || [])[1], look = D.look(src), ids = Object.keys(look.roles);
  look.bad.forEach(b => bad.push(`непонятная часть look: «${b}»`));
  let has = null, edges = 0;
  if (/^(flowchart|graph|stateDiagram-v2)$/.test(type)) {
    const g = type === 'stateDiagram-v2' ? D.states(src) : D.parse(src);
    if (g.fail) return [`не разобрана строка: ${g.fail}`];
    has = new Set([...g.nodes.map(n => n.id), ...g.groups.map(x => x.id)]); edges = g.edges.length;
    if (g.nodes.length > LIMIT.nodes) bad.push(`узлов ${g.nodes.length}, больше ${LIMIT.nodes}: раздели или убери лишнее`);
    for (const n of g.nodes) {
      const w = D.words(n.label);
      if (clean(w.title).length > LIMIT.title) bad.push(`${n.id}: заголовок ${clean(w.title).length} знаков, больше ${LIMIT.title}: «${clean(w.title)}»`);
      if (clean(w.sub).length > LIMIT.sub) bad.push(`${n.id}: пояснение ${clean(w.sub).length} знаков, больше ${LIMIT.sub}`);
    }
    for (const e of g.edges) if (clean(e.label).length > LIMIT.edge) bad.push(`стрелка ${e.from}→${e.to}: подпись длиннее ${LIMIT.edge}: «${clean(e.label)}»`);
  } else if (type === 'sequenceDiagram') {
    has = new Set([...src.matchAll(/^\s*(?:participant|actor)\s+(\S+)/gm)].map(m => m[1]));
    edges = (src.match(/^\s*\S+?\s*-{1,2}(?:>>|>|x|\))[^:]*:/gm) || []).length;
    if (has.size > LIMIT.actors) bad.push(`участников ${has.size}, больше ${LIMIT.actors}`);
    if (edges > LIMIT.messages) bad.push(`сообщений ${edges}, больше ${LIMIT.messages}`);
  } else return bad;
  if (!ids.length && look.view !== 'plain') bad.push('нет ролей: добавь «%% look …»');
  for (const id of ids) if (id.startsWith('#') ? !(+id.slice(1) >= 1 && +id.slice(1) <= edges) : !has.has(id)) bad.push(`в look есть «${id}», а в схеме нет`);
  if (Object.values(look.roles).filter(r => r.includes('main')).length > 1) bad.push('main больше одного: главный узел в схеме один');
  return bad;
}
export function diagrams(filter = []) {
  const out = [];
  for (const f of execSync('git ls-files "*.md"').toString().trim().split('\n')) {
    if (/AUTHORING|README/.test(f) || (filter.length && !filter.some(o => f.includes(o)))) continue;
    const t = readFileSync(f, 'utf8');
    for (const m of t.matchAll(/^([ ]*)```mermaid\n([\s\S]*?)^\1```/gm)) out.push({ file: f, line: t.slice(0, m.index).split('\n').length, src: m[2] });
  }
  return out;
}
if (process.argv[1].endsWith('check_diagrams.mjs')) {
  const all = diagrams(only);
  if (args.includes('--list')) { for (const d of all) console.log(`### ${d.file}:${d.line}\n${d.src}`); process.exit(0); }
  let n = 0;
  for (const d of all) for (const b of check(d.src)) { n++; console.log(`${d.file}:${d.line}: ${b}`); }
  console.log(`схем ${all.length}, замечаний ${n}`); process.exit(n ? 1 : 0);
}
