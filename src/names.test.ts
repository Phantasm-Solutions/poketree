import { describe, expect, it } from 'vitest';
import { strings } from './i18n';
import { nameText, randomName } from './names';
import { cleanName, NAME_WORDS, parseName } from './protocol';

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

  it('returns custom text names unchanged in both languages', () => {
    expect(nameText('Moustafa', 'en')).toBe('Moustafa');
    expect(nameText('مصطفى', 'ar')).toBe('مصطفى');
  });

  it('cleans and validates manual names', () => {
    expect(cleanName('  Ahmed   Ali  ')).toBe('Ahmed Ali');
    expect(cleanName('   ')).toBeNull();
    expect(parseName([1, 2])).toEqual([1, 2]);
    expect(parseName('Player 1')).toBe('Player 1');
  });

  it('rolls word indices in range', () => {
    expect(randomName(() => 0)).toEqual([0, 0]);
    expect(randomName(() => 0.9999)).toEqual([NAME_WORDS - 1, NAME_WORDS - 1]);
  });
});
