import assert from 'node:assert/strict';
import fs from 'node:fs';

const api = fs.readFileSync('web/api/[...path].js', 'utf8');
const recoveryStart = api.indexOf('async function recoverMissingStudentLinks');
const recoveryEnd = api.indexOf('\nfunction json(', recoveryStart);
assert.ok(recoveryStart > 0 && recoveryEnd > recoveryStart, 'A recuperação de vínculos deve existir no backend.');
const recovery = api.slice(recoveryStart, recoveryEnd);

assert.match(api, /CREATE TABLE IF NOT EXISTS crescer_recovery_backups/, 'Deve criar um registro permanente de backup.');
assert.match(api, /CREATE TABLE IF NOT EXISTS crescer_recovery_backup_rows/, 'Deve preservar as linhas originais antes da recuperação.');
assert.match(recovery, /BEGIN[\s\S]*pg_advisory_xact_lock[\s\S]*COMMIT/, 'A recuperação deve ser atômica e protegida contra concorrência.');
assert.match(recovery, /crescer_students[\s\S]*crescer_academic_classes[\s\S]*current_class_id/, 'A turma original deve ser recuperada do cadastro existente.');
assert.match(recovery, /ON CONFLICT \(student_id,school_year\) DO NOTHING/, 'A recuperação não pode duplicar vínculos anuais.');
assert.match(recovery, /recovered_membership/, 'A recuperação deve deixar histórico auditável.');
assert.match(recovery, /remaining[\s\S]*ROLLBACK/, 'Uma recuperação incompleta deve falhar sem gravar alterações parciais.');
assert.doesNotMatch(recovery, /DELETE FROM crescer_students|UPDATE crescer_students SET status='inactive'/, 'A recuperação não pode apagar nem inativar alunos.');
assert.match(api, /await recoverMissingStudentLinks\(db\);\n}/, 'A sincronização futura também deve reparar vínculos ausentes.');

console.log('Student link recovery tests passed: backup, atomic repair, audit history, deduplication and future self-healing are present.');
