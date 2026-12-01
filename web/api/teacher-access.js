export function activeAssignments(assignments = [], capability = null) {
  return assignments.filter(item => item.status === 'active' && (!capability || Number(item[capability])));
}

export function findAssignment(assignments, { classId, subjectId = null, schoolYear = null, selectedId = null, capability = null } = {}) {
  const eligible = activeAssignments(assignments, capability).filter(item =>
    Number(item.class_id) === Number(classId) &&
    (!schoolYear || Number(item.school_year) === Number(schoolYear)) &&
    (!subjectId || Number(item.subject_id) === Number(subjectId))
  );
  return eligible.find(item => Number(item.id) === Number(selectedId)) || eligible[0] || null;
}

export function canAccessAgenda(assignments, agenda) {
  const subjects = Array.isArray(agenda.subject_ids) && agenda.subject_ids.length ? agenda.subject_ids.map(Number) : agenda.subject_id ? [Number(agenda.subject_id)] : [];
  return activeAssignments(assignments, 'can_agenda').some(item =>
    Number(item.class_id) === Number(agenda.class_id) && (!subjects.length || subjects.includes(Number(item.subject_id)))
  );
}

export function visibleClassIds(assignments, capability = null) {
  return new Set(activeAssignments(assignments, capability).map(item => Number(item.class_id)));
}
