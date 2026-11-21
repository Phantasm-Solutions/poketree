// The six pickable characters (docs/phase-2.md). Until their PixelLab art is approved each one is a
// labelled placeholder box in its main outfit colour, from assets/palette.hex.
export const CHARACTERS = [
  { id: 'tennis_boy', color: 0xffffff },
  { id: 'ponytail_girl', color: 0xc4503f },
  { id: 'football_teen', color: 0x3f8f3a },
  { id: 'runner', color: 0x2f86c8 },
  { id: 'club_dad', color: 0x9be0f5 },
  { id: 'hijabi_girl', color: 0x2f5fa8 },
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
