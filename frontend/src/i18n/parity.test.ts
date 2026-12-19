import { describe, expect, it } from 'vitest';
import { en } from './en';
import { hi } from './hi';

/** Messages as dotted keys: `{ a: { b: 'x' } }` becomes `{ 'a.b': 'x' }`. */
function flatten(node: unknown, prefix = ''): Record<string, string> {
  if (typeof node === 'string') return { [prefix]: node };
  if (typeof node !== 'object' || node === null) {
    throw new Error(`${prefix || '(root)'} is neither text nor a group of messages`);
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(node)) {
    Object.assign(out, flatten(value, prefix ? `${prefix}.${key}` : key));
  }
  return out;
}

/** The names inside `{{...}}`, sorted. i18next also allows `{{- name}}` and `{{name, format}}`. */
const placeholders = (text: string) =>
  [...text.matchAll(/\{\{-?\s*([\w.]+)[^}]*\}\}/g)].map((m) => m[1]).sort();

const english = flatten(en);
const hindi = flatten(hi);

// The `Messages` type already makes a missing or extra key a compile error, but it widens
// every value to `string`, so it cannot see a dropped placeholder or an empty text. And a type
// error only shows in the build, not in `pnpm test`.
describe('English and Hindi messages', () => {
  it('have the same keys', () => {
    const inEnglish = Object.keys(english);
    const inHindi = Object.keys(hindi);
    expect({
      missingInHindi: inEnglish.filter((k) => !(k in hindi)),
      extraInHindi: inHindi.filter((k) => !(k in english)),
    }).toEqual({ missingInHindi: [], extraInHindi: [] });
  });

  it('use the same {{placeholders}}, so no value shows up raw or goes missing', () => {
    const mismatched = Object.keys(english)
      .filter((key) => key in hindi)
      .map((key) => ({
        key,
        english: placeholders(english[key] ?? ''),
        hindi: placeholders(hindi[key] ?? ''),
      }))
      .filter((m) => m.english.join() !== m.hindi.join());
    expect(mismatched).toEqual([]);
  });

  it.each([
    ['English', english],
    ['Hindi', hindi],
  ])('have no empty %s text', (_language, messages) => {
    const empty = Object.entries(messages)
      .filter(([, text]) => text.trim() === '')
      .map(([key]) => key);
    expect(empty).toEqual([]);
  });
});
