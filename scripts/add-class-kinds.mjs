// Adds classKinds to site/data/macro.json: one letter per class (C class, I interface, E enum, A annotation, - unknown),
// taken from the type kinds in site/data/micro.json. Run from the repo root: node scripts/add-class-kinds.mjs
import fs from 'node:fs';
const M = JSON.parse(fs.readFileSync('site/data/macro.json', 'utf8'));
const D = JSON.parse(fs.readFileSync('site/data/micro.json', 'utf8'));
const kind = new Map(D.types.map(([n, k]) => [n, k]));
const letter = { Class: 'C', Interface: 'I', Enum: 'E', Annotation: 'A' };
M.classKinds = M.classes.map(([n]) => letter[kind.get(n)] || '-').join('');
fs.writeFileSync('site/data/macro.json', JSON.stringify(M));
const n = {}; for (const c of M.classKinds) n[c] = (n[c] || 0) + 1; console.log(n);
