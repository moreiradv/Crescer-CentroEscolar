import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync(new URL('../web/vercel.json', import.meta.url)));
const api = readFileSync(new URL('../web/api/[...path].js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');

const globalHeaders = Object.fromEntries(config.headers[0].headers.map(item => [item.key, item.value]));
for (const key of ['Content-Security-Policy', 'Strict-Transport-Security', 'X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy', 'Permissions-Policy']) {
  assert.ok(globalHeaders[key], `Cabeçalho de segurança ausente: ${key}`);
}
assert.match(globalHeaders['Content-Security-Policy'], /frame-ancestors 'none'/);
assert.match(globalHeaders['Content-Security-Policy'], /object-src 'none'/);
assert.match(api, /async function requireUser\(req, roles\)/);
assert.match(api, /MANAGER_ONLY_ROUTES\.some\(pattern => pattern\.test\(path\)\)/);
assert.match(api, /Somente a Gestão Escolar pode alterar cadastros de alunos/);
assert.match(api, /Somente Administração e Gestão Escolar podem alterar a Biblioteca/);
assert.doesNotMatch(app, /SENHA:\s*\$\{/i, 'A interface não pode renderizar senhas existentes.');
assert.match(api, /cache-control', 'no-store'/);

console.log('Security checks passed: browser headers, no-store APIs, authentication guards, manager permissions and protected password display.');
