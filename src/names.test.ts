import { describe, expect, it } from 'vitest';
import { strings } from './i18n';
import { nameText, randomName } from './names';
import { NAME_WORDS } from './protocol';

describe('names', () => {
  it('has exactly NAME_WORDS words of each kind in both languages', () => {
    for (const lang of ['en', 'ar'] as const) {
      const keys = Object.keys(strings[lang]);
      expect(keys.filter((k) => k.startsWith('nameAdj_'))).toHaveLength(NAME_WORDS);
      expect(keys.filter((k) => k.startsWith('nameNoun_'))).toHaveLength(NAME_WORDS);
    }
  });

  it('puts the adjective first in English and after the noun in Arabic', () => {
    expect(nameText([0, 0], 'en')).toBe('Swift Falcon');
    expect(nameText([0, 0], 'ar')).toBe('الصقر السريع');
  });

  it('rolls word indices in range', () => {
    expect(randomName(() => 0)).toEqual([0, 0]);
    expect(randomName(() => 0.9999)).toEqual([NAME_WORDS - 1, NAME_WORDS - 1]);
  });
});
