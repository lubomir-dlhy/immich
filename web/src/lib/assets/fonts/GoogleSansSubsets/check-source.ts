import type { Plugin } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const directory = import.meta.dirname;
const sourceFont = path.join(directory, '../GoogleSans/GoogleSans.ttf');
const rebuildCommand =
  'uv run --no-project --with fonttools==4.69.1 --with brotli==1.2.1 python web/src/lib/assets/fonts/GoogleSansSubsets/build.py';

export const checkFontSource = (): Plugin => ({
  name: 'immich:check-font-source',
  buildStart() {
    const { sha256 } = JSON.parse(readFileSync(path.join(directory, 'source.json'), 'utf8')) as { sha256: string };
    const actual = createHash('sha256').update(readFileSync(sourceFont)).digest('hex');
    if (actual !== sha256) {
      throw new Error(
        `GoogleSans.ttf changed, so its web subsets are out of date. Rebuild them with:\n${rebuildCommand}`,
      );
    }
  },
});
