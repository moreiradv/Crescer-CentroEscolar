import assert from 'node:assert/strict';
import { filterEnrollmentRecords, mergeEnrollmentRecords } from '../web/api/enrollment-recovery.js';

const previous = {
  id: 14,
  student_id: 8,
  registration: '2026008',
  student_name: 'Nadine',
  guardian_name: 'Maria',
  school_year: 2026,
  class_id: 3,
  grade_id: 5,
  enrollment_date: '2026-02-02',
  status: 'completed',
  initial_total_cents: 45000,
};

const automaticDraft = {
  id: 1000000000,
  student_id: 8,
  registration: '2026008',
  student_name: 'Nadine',
  school_year: 2026,
  class_id: 3,
  enrollment_date: '2026-01-01',
  status: 'draft',
  initial_total_cents: 0,
};

const merged = mergeEnrollmentRecords([previous], [automaticDraft]);
assert.equal(merged.length, 1, 'a matrícula completa anterior não pode ser escondida pelo rascunho automático');
assert.equal(merged[0].status, 'completed');
assert.equal(merged[0].initial_total_cents, 45000);

const recovered = mergeEnrollmentRecords([], [previous]);
assert.deepEqual(recovered, [previous], 'o snapshot deve restaurar a matrícula quando a origem estiver indisponível');

const newStudent = { ...automaticDraft, id: 1000000001, student_id: 19, registration: '2028019', student_name: 'Lívia', school_year: 2028, class_id: 9 };
const preserved = mergeEnrollmentRecords([previous], [automaticDraft, newStudent]);
assert.equal(preserved.length, 2);
assert.ok(preserved.some(row => row.student_id === 19));

assert.deepEqual(filterEnrollmentRecords(preserved, { school_year: 2026 }).map(row => row.id), [14]);
assert.deepEqual(filterEnrollmentRecords(preserved, { search: 'nadine' }).map(row => row.id), [14]);
assert.deepEqual(filterEnrollmentRecords(preserved, { search: '2028019' }), [], 'o identificador legado não deve mais ser pesquisável');
assert.deepEqual(filterEnrollmentRecords(preserved, { class_id: 9 }).map(row => row.id), [1000000001]);

console.log('Enrollment recovery tests passed: previous records win, snapshots restore data, local additions remain visible, and filters preserve results.');
