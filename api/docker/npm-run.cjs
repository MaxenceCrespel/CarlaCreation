#!/usr/bin/env node
// Remplaçant de npm dans l'image de production (voir api/Dockerfile).
//
// Le vrai npm n'est pas livré : il embarque ses propres copies de tar,
// brace-expansion, undici… qui accumulaient les failles signalées par Trivy
// sans être utilisées par le site. Le conteneur ne s'en sert que pour lancer
// les scripts de package.json (`docker compose exec web npm run
// migration:run`, `npm run backup`, `npm run seed`…) : ce fichier fait
// exactement ça, et rien d'autre (pas d'install, pas de npx).
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const [command, name, ...rest] = process.argv.slice(2);
if (command !== 'run' || !name) {
  console.error("npm n'est pas installé dans cette image : seul « npm run <script> » est disponible.");
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
const script = pkg.scripts && pkg.scripts[name];
if (!script) {
  console.error(`Script « ${name} » introuvable dans package.json.`);
  process.exit(1);
}

// `npm run x -- a b` transmet a et b au script, chacun protégé pour sh.
const args = rest[0] === '--' ? rest.slice(1) : rest;
const quote = (a) => `'${a.replace(/'/g, `'\\''`)}'`;
const line = [script, ...args.map(quote)].join(' ');

const result = spawnSync('sh', ['-c', line], {
  stdio: 'inherit',
  env: { ...process.env, PATH: `${path.resolve('node_modules/.bin')}:${process.env.PATH}` },
});
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
