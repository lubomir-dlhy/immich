import type { Handle } from '@sveltejs/kit/hooks';
import { handle } from '../../../../hooks.server';
import css from './google-sans.css?raw';

type Translations = { [key: string]: string | Translations };

const MAX_PRELOADED_BYTES = 240_000;

const extraFiles: Record<string, string[]> = {
  bn: ['bengali'],
  gu: ['gujarati'],
  he: ['hebrew'],
  hi: ['devanagari'],
  hy: ['armenian'],
  ka: ['georgian'],
  km: ['khmer'],
  kn: ['kannada'],
  ml: ['malayalam'],
  mr: ['devanagari'],
  ne: ['devanagari'],
  pa: ['gurmukhi'],
  ta: ['tamil'],
  te: ['telugu'],
  th: ['thai'],
};

const translations = import.meta.glob<Translations>('../../../../../../i18n/*.json', {
  eager: true,
  import: 'default',
});

const fontFaces = [...css.matchAll(/GoogleSans-(\w+)\.woff2.*?unicode-range:\s*([^;]+);/gs)]
  .map(([, name, ranges]) => ({
    name,
    ranges: ranges.split(/,\s*/).map((range) => {
      const [start, end = start] = range.slice(2).split('-', 2);
      return [Number.parseInt(start, 16), Number.parseInt(end, 16)];
    }),
  }))
  .toReversed();

const findFile = (character: string) => {
  const codepoint = character.codePointAt(0)!;
  return fontFaces.find(({ ranges }) => ranges.some(([start, end]) => codepoint >= start && codepoint <= end))?.name;
};

const collectText = (value: string | Translations): string =>
  typeof value === 'string'
    ? value
    : Object.values(value)
        .map((child) => collectText(child))
        .join('');

const getPreloadedFont = async () => {
  let url = '';
  const resolve = (_: unknown, options: { transformPageChunk: (input: { html: string }) => string }) => {
    url = options.transformPageChunk({ html: '%app.font%' });
    return new Response();
  };
  await handle({ event: {}, resolve } as unknown as Parameters<Handle>[0]);
  return url;
};

describe('GoogleSans subsets', () => {
  it('should preload only the main file and keep it small', async () => {
    const url = await getPreloadedFont();
    expect(url).toContain('GoogleSans-main.woff2');

    const font = await fetch(url).then((response) => response.arrayBuffer());
    expect(font.byteLength).toBeGreaterThan(0);
    expect(font.byteLength).toBeLessThan(MAX_PRELOADED_BYTES);
  });

  it.each(Object.entries(translations))('should not need unexpected files for %s', (path, messages) => {
    const language = path.split('/').pop()!.replace('.json', '');
    const files = new Set([...collectText(messages)].map((character) => findFile(character)));
    files.delete(undefined);
    files.delete('main');
    expect([...files]).toEqual(extraFiles[language] ?? []);
  });
});
