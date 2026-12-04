import { describe, expect, it } from 'vitest';
import type { S } from '../api/client';
import { pickedLibrary } from '../lib/libraries';

const lib = (id: number) => ({ id, name: `L${id}`, path: `/l${id}`, languages: [], languageFolders: false, folder: `/l${id}` }) as S['LibraryChoice'];

describe('pickedLibrary', () => {
  const choices = [lib(1), lib(2), lib(3)];
  it('keeps the one picked', () => expect(pickedLibrary(choices, 3, 2)?.id).toBe(3));
  it("starts where the title's other editions are", () => expect(pickedLibrary(choices, undefined, 2)?.id).toBe(2));
  it('falls back to the first that takes the language', () => {
    expect(pickedLibrary(choices, 9, 8)?.id).toBe(1);
    expect(pickedLibrary([], 1)).toBeUndefined();
  });
});
