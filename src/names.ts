import { type Key, type Lang, getLang, strings } from './i18n';
import { NAME_WORDS, type Name } from './protocol';

const KEY = 'poketree.name';

export const randomName = (rand = Math.random): Name => [Math.floor(rand() * NAME_WORDS), Math.floor(rand() * NAME_WORDS)];

/** A name in the current language, e.g. "Swift Falcon" / "الصقر السريع". */
export function nameText([adj, noun]: Name, lang: Lang = getLang()) {
  const s = strings[lang];
  return s.nameFormat.replace('{adj}', s[`nameAdj_${adj}` as Key]).replace('{noun}', s[`nameNoun_${noun}` as Key]);
}

/** This device's name; a new one is made and kept on first visit (storage can be blocked: then it changes per visit). */
export function myName(): Name {
  try {
    const n = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (Array.isArray(n) && n.length === 2 && n.every((w) => Number.isInteger(w) && w >= 0 && w < NAME_WORDS)) return n as Name;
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
