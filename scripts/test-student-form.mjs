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
assert.doesNotMatch(html, /id="studentEmail"|id="studentGuardian"|id="studentBirthDate"|id="studentAddress"|id="studentEnrollmentNotes"/);
assert.match(app, /schoolYear:Number\(\$\('#studentYear'\)\.value\)/, 'o ano selecionado deve ser enviado ao servidor');
assert.match(app, /availableSchoolYears=.*classes\.map/, 'anos cadastrados nas turmas devem aparecer no formulário');
assert.match(studentHandler, /schoolYear = Number\(klass\?\.school_year\)/, 'a turma deve ser a fonte oficial do ano letivo');
assert.match(studentHandler, /requestedYear && requestedYear !== schoolYear/, 'divergências reais entre turma e ano devem ser explicadas');
assert.doesNotMatch(studentHandler, /OFFICIAL_SCHOOL_YEARS\.includes\(schoolYear\)/, 'o cadastro não deve ficar preso a uma lista fixa de anos');
assert.match(worker, /motherName \|\| fatherName/);
assert.match(worker, /guardianPhone, null, null, null, classId/, 'e-mail, endereço e observações devem ser opcionais no cadastro básico');

console.log('student-form: ano enviado e derivado da turma; cadastro básico sem e-mail validado');
