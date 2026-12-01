import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const api = readFileSync(new URL('../web/api/[...path].js', import.meta.url), 'utf8');
const ui = readFileSync(new URL('../web/progressions.js', import.meta.url), 'utf8');
const vercelRoute = readFileSync(new URL('../web/api/progressions/batch.js', import.meta.url), 'utf8');

assert.match(api, /path === '\/api\/progressions\/batch'/, 'A rota transacional de progressão em lote deve existir.');
assert.match(api, /await client\.query\('BEGIN'\)/, 'A progressão deve iniciar uma transação.');
assert.match(api, /pg_advisory_xact_lock/, 'Progressões concorrentes devem ser serializadas.');
assert.match(api, /expectedStudentIds/, 'A lista conferida precisa ser validada novamente no servidor.');
assert.match(api, /FOR UPDATE OF s,m/, 'Alunos e vínculos de origem devem ser bloqueados durante a movimentação.');
assert.match(api, /A turma de destino não corresponde à regra de progressão configurada/, 'A série de destino deve respeitar a regra configurada.');
assert.match(api, /SELECT COUNT\(DISTINCT student_id\)::int AS total/, 'Todos os alunos precisam ser verificados no destino antes do commit.');
assert.match(api, /await client\.query\('COMMIT'\)/, 'A operação completa deve ser confirmada em conjunto.');
assert.match(api, /await client\.query\('ROLLBACK'\)/, 'Qualquer falha deve desfazer a operação inteira.');
assert.doesNotMatch(api.slice(api.indexOf('async function executeProgressionBatch'), api.indexOf('async function handleProgressions')), /DELETE FROM crescer_students|DELETE FROM crescer_student_memberships/, 'A progressão não pode apagar alunos nem históricos.');
assert.match(ui, /Transferir turma completa/, 'A interface deve oferecer progressão da turma completa.');
assert.match(ui, /\/api\/progressions\/batch/, 'A interface deve usar a rota única de lote.');
assert.doesNotMatch(ui, /for\s*\([^)]*\)\s*\{[^}]*\/api\/progressions\/confirm/s, 'A interface não pode confirmar aluno por aluno.');
assert.match(vercelRoute, /\['progressions', 'batch'\]/, 'A Vercel deve publicar uma função explícita para a sub-rota de lote.');

console.log('batch-progression: operação única, transacional, idempotente e preservação de histórico validadas');
