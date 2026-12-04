import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const api = readFileSync(new URL('../web/api/[...path].js', import.meta.url), 'utf8');
const selectorStart = api.indexOf('async function activeDatabase()');
const selectorEnd = api.indexOf('\nexport function databaseProvider()', selectorStart);
const selector = api.slice(selectorStart, selectorEnd);

assert.ok(selectorStart > 0 && selectorEnd > selectorStart, 'A seleção do banco precisa existir.');
assert.match(api, /async function completedNeonMigration\(target\)/, 'O Neon deve ser verificado antes do banco antigo.');
assert.match(api, /migration_key='initial-neon-import-v1'/, 'A migração concluída precisa possuir marcador persistente.');
assert.ok(selector.indexOf('completedNeonMigration(target)') < selector.indexOf('migrateLegacyDatabaseToNeon(legacy, target)'), 'O marcador do Neon deve ser consultado antes de tentar acessar o Prisma antigo.');
assert.match(selector, /if \(completed\)[\s\S]*activeDatabaseProvider = 'neon';[\s\S]*return target;/, 'Uma migração concluída deve selecionar o Neon imediatamente.');
assert.match(selector, /stage: 'checking-neon'/, 'Falhas reais do Neon devem continuar diagnosticáveis.');

console.log('database-selection: Neon migrado é selecionado sem depender do Prisma expirado');
