import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const html = read('../web/index.html');
const app = read('../web/app.js');
const api = read('../web/api/[...path].js');
const worker = read('../worker/index.js');
const studentHandler = api.slice(api.indexOf('async function handleStudents'), api.indexOf('async function handleAnnualEnrollments'));

assert.match(html, /id="studentYear" required/);
assert.match(html, /id="studentClass" required/);
assert.match(html, /id="studentName"[^>]*required/);
assert.match(html, /id="studentFather"[^>]*required/);
assert.match(html, /id="studentMother"[^>]*required/);
assert.match(html, /id="studentPhone"[^>]*required/);
assert.doesNotMatch(html, /id="studentEmail"|id="studentGuardian"|id="studentBirthDate"|id="studentAddress"|id="studentEnrollmentNotes"|id="studentExisting"/);
assert.match(app, /const schoolYear=Number\(klass\.school_year\)/, 'o ano deve ser obtido da turma selecionada');
assert.match(app, /availableSchoolYears=.*classes\.map/, 'anos cadastrados nas turmas devem aparecer no formulário');
assert.match(studentHandler, /schoolYear = Number\(klass\?\.school_year\)/, 'a turma deve ser a fonte oficial do ano letivo');
assert.doesNotMatch(studentHandler, /requestedYear && requestedYear !== schoolYear/, 'um valor antigo do navegador não pode invalidar uma turma válida');
assert.match(studentHandler, /OFFICIAL_SCHOOL_YEARS\.includes\(schoolYear\)/, 'o banco deve aceitar explicitamente 2026, 2027, 2028 e 2029');
assert.match(studentHandler, /saved: true[\s\S]*classId[\s\S]*schoolYear/, 'o servidor deve confirmar o vínculo gravado');
assert.match(studentHandler, /pg_advisory_xact_lock/, 'cadastros simultâneos não podem reutilizar identificadores');
assert.match(app, /O banco não confirmou o cadastro do aluno/, 'a interface só deve confirmar após a resposta persistente');
assert.match(worker, /motherName \|\| fatherName/);
assert.match(worker, /guardianPhone, null, null, null, classId/, 'e-mail, endereço e observações devem ser opcionais no cadastro básico');

console.log('student-form: ano enviado e derivado da turma; cadastro básico sem e-mail validado');
