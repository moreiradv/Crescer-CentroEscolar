function normalized(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

export function enrollmentIdentity(row) {
  const student = Number(row?.student_id) || `${normalized(row?.student_name)}:${String(row?.birth_date || '')}`;
  return `${student}:${Number(row?.school_year) || 0}`;
}

export function mergeEnrollmentRecords(primaryRows = [], localRows = []) {
  const primary = Array.isArray(primaryRows) ? primaryRows : [];
  const local = Array.isArray(localRows) ? localRows : [];
  const protectedKeys = new Set(primary.map(enrollmentIdentity));
  return [...primary, ...local.filter(row => !protectedKeys.has(enrollmentIdentity(row)))];
}

export function filterEnrollmentRecords(rows = [], query = {}) {
  const search = normalized(query.search);
  const year = Number(query.school_year || 0);
  const gradeId = Number(query.grade_id || 0);
  const classId = Number(query.class_id || 0);
  const from = String(query.from || '');
  const to = String(query.to || '');
  return rows.filter(row => {
    if (search && ![row.student_name, row.guardian_name].some(value => normalized(value).includes(search))) return false;
    if (year && Number(row.school_year) !== year) return false;
    if (gradeId && Number(row.grade_id) !== gradeId) return false;
    if (classId && Number(row.class_id) !== classId) return false;
    if (/^\d{4}-\d{2}-\d{2}$/.test(from) && String(row.enrollment_date || '') < from) return false;
    if (/^\d{4}-\d{2}-\d{2}$/.test(to) && String(row.enrollment_date || '') > to) return false;
    return true;
  });
}
