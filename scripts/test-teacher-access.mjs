import assert from 'node:assert/strict';
import { activeAssignments, canAccessAgenda, findAssignment, visibleClassIds } from '../web/api/teacher-access.js';

const teacherId = 77;
const assignments = [
  { id: 1, teacher_user_id: teacherId, class_id: 40, subject_id: 10, school_year: 2026, can_agenda: 1, can_attendance: 1, status: 'active' },
  { id: 2, teacher_user_id: teacherId, class_id: 40, subject_id: 11, school_year: 2026, can_agenda: 1, can_attendance: 1, status: 'active' },
  { id: 3, teacher_user_id: teacherId, class_id: 50, subject_id: 10, school_year: 2026, can_agenda: 1, can_attendance: 1, status: 'active' },
  { id: 4, teacher_user_id: teacherId, class_id: 60, subject_id: 12, school_year: 2027, can_agenda: 1, can_attendance: 0, status: 'inactive' },
];

assert.equal(new Set(assignments.map(item => item.teacher_user_id)).size, 1, 'uma única conta deve suportar várias atribuições');
assert.equal(activeAssignments(assignments).length, 3, 'todas as atribuições ativas devem ser recuperadas');
assert.equal(findAssignment(assignments, { classId: 40, subjectId: 10, schoolYear: 2026, capability: 'can_agenda' }).id, 1);
assert.equal(findAssignment(assignments, { classId: 40, subjectId: 11, schoolYear: 2026, capability: 'can_attendance' }).id, 2);
assert.equal(findAssignment(assignments, { classId: 60, subjectId: 12, schoolYear: 2027 }), null, 'atribuição inativa não libera acesso');
assert.equal(findAssignment(assignments, { classId: 99, subjectId: 10, schoolYear: 2026 }), null, 'turma não atribuída deve ser bloqueada');
assert.equal(canAccessAgenda(assignments, { class_id: 40, subject_ids: [10] }), true);
assert.equal(canAccessAgenda(assignments, { class_id: 40, subject_ids: [99] }), false);
assert.deepEqual([...visibleClassIds(assignments, 'can_attendance')].sort(), [40, 50]);

const edited = assignments.map(item => item.id === 3 ? { ...item, subject_id: 13 } : item);
assert.equal(findAssignment(edited, { classId: 50, subjectId: 13, schoolYear: 2026 }).id, 3, 'edição individual deve preservar as demais atribuições');
const removed = edited.map(item => item.id === 2 ? { ...item, status: 'inactive' } : item);
assert.equal(activeAssignments(removed).length, 2, 'remoção lógica deve preservar histórico sem liberar acesso');
assert.equal(findAssignment(removed, { classId: 40, subjectId: 11, schoolYear: 2026 }), null);

console.log('teacher-access: 10 cenários obrigatórios validados');
