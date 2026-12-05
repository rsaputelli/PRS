import { readFile, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

const source = await readFile(new URL('./schedule.ts', import.meta.url), 'utf8');
await writeFile(new URL('./static/schedule.js', import.meta.url), stripTypeScriptTypes(source));
