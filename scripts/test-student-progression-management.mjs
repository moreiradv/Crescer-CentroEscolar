import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const html = read('../web/index.html');
const app = read('../web/app.js');
const progression = read('../web/progressions.js');
const api = read('../web/api/[...path].js');

for (const id of ['progressionSourceYear','progressionSourceClass','progressionTargetYear','progressionTargetClass']) {
  assert.match(html, new RegExp(`id="${id}"`), `O seletor ${id} deve existir.`);
}
for (const year of [2026,2027,2028,2029]) assert.match(html, new RegExp(`<option value="${year}">${year}</option>`), `O ano ${year} deve estar disponível.`);
assert.match(progression, /sourceYear.*sourceClassId/s, 'Ano e turma de origem devem identificar a transição.');
assert.match(progression, /targetYear.*progressionTargetClass/s, 'Ano e turma de destino devem ser independentes.');
assert.ok(progression.includes('/6\\D*ANO/i'), 'A interface deve priorizar a rota obrigatória do 6º ano quando disponível.');
assert.match(app, /data-delete-student/, 'Cada aluno deve oferecer a ação Excluir aluno.');
assert.match(app, /confirm\(`Excluir o aluno \$\{student\.name\}/, 'A exclusão deve confirmar o nome do aluno.');
assert.match(app, /result\?\.inactivated/, 'A interface só deve confirmar após o banco responder pela inativação.');
const deleteBlock = api.slice(api.indexOf("if (req.method === 'DELETE')"), api.indexOf("if (req.method !== 'PUT')"));
assert.match(deleteBlock, /BEGIN/);
assert.match(deleteBlock, /status='inactive'/);
assert.match(deleteBlock, /recordStudentHistory/);
assert.match(deleteBlock, /COMMIT/);
assert.match(deleteBlock, /ROLLBACK/);
assert.doesNotMatch(deleteBlock, /DELETE FROM crescer_students|DELETE FROM crescer_student_memberships/);
assert.match(api, /studentRows\(db, context, \{ includeInactive: true \}\)/, 'O histórico autorizado deve continuar acessível após a inativação.');
assert.match(api, /Somente a Gestão Escolar pode consultar o histórico completo do aluno/, 'Professores não podem acessar o histórico administrativo completo.');

console.log('student-progression-management: anos, progressão em lote e exclusão lógica segura validados');
