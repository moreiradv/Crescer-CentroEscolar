import assert from 'node:assert/strict';
import fs from 'node:fs';

const html=fs.readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
const reports=fs.readFileSync(new URL('../web/reports.js',import.meta.url),'utf8');
const styles=fs.readFileSync(new URL('../web/styles.css',import.meta.url),'utf8');

assert.doesNotMatch(html,/data-report-level|Níveis de relatório|>Institucional<|>Por turma<|>Individual</);
assert.doesNotMatch(reports,/activeReportLevel|setReportLevel|data-report-level/);
assert.doesNotMatch(styles,/\.report-levels/);

for(const id of ['reportStartDate','reportEndDate','reportClassFilter','reportStudentFilter','reportSubjectFilter','reportYearFilter','previewReportBtn','indicatorScore','classRanking','indicatorDonut','riskStudents'])assert.match(html,new RegExp(`id="${id}"`));
for(const format of ['pdf','docx','xlsx','pptx'])assert.match(html,new RegExp(`data-report-format="${format}"`));
for(const functionName of ['getReportData','renderReportPreview','exportPdf','exportDocx','exportXlsx','exportPptx'])assert.match(reports,new RegExp(`function ${functionName}\\(`));

console.log('unified-indicators: navegação removida e indicadores, filtros e exportações preservados');
