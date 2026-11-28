import { type Key, type Lang, getLang, strings } from './i18n';
import { NAME_WORDS, type Name, parseName } from './protocol';

const KEY = 'poketree.name';

export const randomName = (rand = Math.random): Name => [Math.floor(rand() * NAME_WORDS), Math.floor(rand() * NAME_WORDS)];

/** A name in the current language, e.g. "Swift Falcon" / "الصقر السريع", or a custom text name as entered. */
export function nameText(n: Name, lang: Lang = getLang()) {
  if (typeof n === 'string') return n;
  const [adj, noun] = n;
  const s = strings[lang];
  return s.nameFormat.replace('{adj}', s[`nameAdj_${adj}` as Key]).replace('{noun}', s[`nameNoun_${noun}` as Key]);
}

/** This device's name; a new one is made and kept on first visit (storage can be blocked: then it changes per visit). */
export function myName(): Name {
  try {
    const n = parseName(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
    if (n !== null) return n;
  } catch {
    // unreadable: make a new one
  }
  const n = randomName();
  saveName(n);
  return n;
}

export function saveName(n: Name): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(n));
  } catch {
    // not saved
  }
}
