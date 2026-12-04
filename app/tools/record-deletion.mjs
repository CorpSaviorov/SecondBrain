import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {BrainStore, DEFAULT_DB} from '../store.mjs';
import {changeRecords} from '../record-deletion.mjs';

const [planFile, flag] = process.argv.slice(2);
if (!planFile || (flag !== undefined && flag !== '--apply')) {
 throw Error('Usage: node tools/record-deletion.mjs <plan.json> [--apply]');
}
const filename = process.env.BRAIN_DB || DEFAULT_DB;
const plan = JSON.parse(fs.readFileSync(planFile,'utf8').replace(/^\uFEFF/,''));
const reader = new DatabaseSync(filename,{readOnly:true,timeout:10000});
try {
 const records = [];
 for (const [action, rows] of Object.entries(plan)) {
  if (!['forget','redact'].includes(action) || !Array.isArray(rows)) throw Error('Invalid cleanup plan.');
  for (const row of rows) {
   const current = reader.prepare('SELECT revision FROM sources WHERE id=?').get(row.id);
   if (!current || current.revision !== row.revision) throw Error(`Missing or updated record: ${row.id}`);
   records.push({action,id:row.id});
  }
 }
 console.log(JSON.stringify({apply:flag==='--apply',records}));
} finally {
 reader.close();
}
if (flag === '--apply') {
 const store = new BrainStore(filename);
 try {
  const result = changeRecords(store,plan);
  console.log(JSON.stringify(result));
 } finally {
  store.close();
 }
}
