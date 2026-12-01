import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const html = read('../web/index.html');
const reports = read('../web/reports.js');
const api = read('../web/api/[...path].js');
const worker = read('../worker/index.js');

for (const id of ['reportType','reportStartDate','reportEndDate','reportStageFilter','reportYearFilter','reportClassFilter','reportStudentFilter','reportSubjectFilter','reportTeacherFilter','generateReportBtn','reportFormatModal','openAgendaReport']) assert.match(html,new RegExp(`id="${id}"`));
assert.match(html,/value="frequency">Frequência por aluno/);
assert.match(html,/value="agenda">Agenda por disciplina/);
for (const format of ['docx','pdf','pptx','xlsx']) assert.match(html,new RegExp(`data-report-format="${format}"`));

for (const fn of ['getFrequencyReportData','getAgendaReportData','getReportData','renderReportPreview','exportDocx','exportPdf','exportPptx','exportXlsx']) assert.match(reports,new RegExp(`function ${fn}\\(`));
assert.match(reports,/student_id/);
assert.match(reports,/\/api\/report-agendas/);
assert.match(reports,/Selecione o aluno do relatório de frequência/);
assert.match(reports,/Selecione a disciplina do relatório de agenda/);
assert.match(reports,/Registros cronológicos da disciplina/);
assert.match(reports,/Histórico individual por data/);

assert.match(api,/async function handleAgendaReports/);
assert.match(api,/subjectIds\.includes\(subjectId\)|ids\.includes\(subjectId\)/);
assert.match(api,/String\(item\.agenda_date\) < from/);
assert.match(api,/String\(item\.agenda_date\) > to/);
assert.match(worker,/requestedStudentId/);
assert.match(worker,/a\.student_id = \?/);
assert.match(worker,/attendanceDetails/);

console.log('custom-reports: frequência individual, agenda por disciplina e quatro formatos validados na estrutura');
