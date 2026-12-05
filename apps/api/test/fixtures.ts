import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const FIXTURE_DIR = join(__dirname, '..', 'fixtures');
export const fixture = (name: string): string => readFileSync(join(FIXTURE_DIR, name), 'utf8');
