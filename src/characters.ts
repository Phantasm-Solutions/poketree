// The six pickable characters (docs/phase-2.md); their sprite sheets are `char_<id>` in assets/manifest.json.
export const CHARACTERS = [
  { id: 'tennis_boy' },
  { id: 'ponytail_girl' },
  { id: 'football_teen' },
  { id: 'runner' },
  { id: 'club_dad' },
  { id: 'hijabi_girl' },
] as const;

export type CharacterId = (typeof CHARACTERS)[number]['id'];

const KEY = 'poketree.character';

/** The pick saved on this device, if any (storage can be blocked, e.g. private mode). */
export function savedCharacter(): CharacterId | null {
  try {
    const id = localStorage.getItem(KEY);
    return CHARACTERS.some((c) => c.id === id) ? (id as CharacterId) : null;
  } catch {
    return null;
  }
}

export function saveCharacter(id: CharacterId): void {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // not saved: the picker shows again next visit
  }
}
