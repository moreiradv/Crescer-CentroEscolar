import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const html = read('../web/index.html');
const app = read('../web/app.js');
const enrollments = read('../web/enrollments.js');
const reports = read('../web/reports.js');
const progressions = read('../web/progressions.js');
const api = read('../web/api/[...path].js');
const worker = read('../worker/index.js');

assert.doesNotMatch(html, /id="(?:studentRegistration|enrollmentRegistration)"/);
assert.doesNotMatch(html, /<th>\s*Matrícula\s*<\/th>/i);
assert.doesNotMatch(html, /informe matrícula e dados/i);
assert.match(html, />Matrículas</, 'o módulo de Matrículas deve continuar disponível');
assert.match(html, /Taxa de matrícula/, 'a taxa financeira de matrícula deve continuar disponível');

for (const [name, source] of Object.entries({ app, enrollments, reports, progressions })) {
  assert.doesNotMatch(source, /studentRegistration|enrollmentRegistration|\.registration\b/, `${name} ainda usa o campo de matrícula do aluno`);
}

assert.doesNotMatch(api, /input\.registration|Informe matrícula/i);
assert.match(api, /internalStudentKey = `SYS-/);
assert.match(api, /delete cleaned\.enrollment\.registration/);
assert.match(api, /withoutStudentRegistration/);

assert.doesNotMatch(worker, /body\.registration|Informe matrícula/i);
assert.match(worker, /`SYS-\$\{now\}-\$\{randomHex\(4\)\}`/);
assert.match(worker, /result\.results\.map\(\(\{ registration:/);

console.log('student-registration: campo removido da interface, validações, consultas, relatórios e respostas públicas');
