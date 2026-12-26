// Разбор схем: узлы, стрелки, группы, строка «%% look» и выбор вида. Запуск: node --test tools/diagram.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { check } from './check_diagrams.mjs';
const D = createRequire(import.meta.url)('../assets/js/diagram-parse.js');
const kind = src => D.shapeOf(D.parse(src)).kind;

test('look: роли, стрелки и вид; незнакомое слово попадает в bad', () => {
  const l = D.look('flowchart TD\n%% look user: A B | bad: #2 | main: B | view: stack | rainbow: C');
  assert.deepEqual(l.roles.B, ['user', 'main']); assert.deepEqual(l.roles['#2'], ['bad']); assert.equal(l.view, 'stack'); assert.equal(l.bad.length, 1);
});
test('цепочка рисуется карточками, пересечения остаются схемой', () => {
  assert.equal(kind('flowchart LR\nA[Раз] --> B[Два] --> C[Три]'), 'chain');
  assert.equal(kind('flowchart LR\nA --> B\n%% look view: stack'), 'stack');
  assert.equal(kind('flowchart LR\nA --> C\nA --> D\nB --> C\nB --> D\nD --> A'), 'graph');
});
test('подписи: кавычки, стрелка с текстом, группа со скобками', () => {
  const g = D.parse('flowchart TD\nsubgraph S["Сервер [linux]"]\nA["Ядро<br>процессы"]\nend\nA -->|"читает файл"| B[(База)]\nA -.-x C');
  assert.ok(!g.fail, g.fail); assert.equal(g.groups.length, 1); assert.equal(g.edges[0].label.replace(/"/g, ''), 'читает файл'); assert.equal(g.edges.length, 2);
  assert.equal(D.words(g.nodes.find(n => n.id === 'A').label).title, 'Ядро');
});
test('проверка находит схему без ролей, лишний узел в look и длинную подпись', () => {
  assert.match(check('flowchart TD\nA --> B\n').join(), /нет ролей/);
  assert.match(check('flowchart TD\n%% look user: A Z\nA --> B\n').join(), /«Z»/);
  assert.match(check(`flowchart TD\n%% look user: A\nA[${'д'.repeat(50)}] --> B\n`).join(), /заголовок 50/);
  assert.deepEqual(check('flowchart TD\n%% look user: A | app: B | main: B\nA[Ты] --> B[Магазин]\n'), []);
});
