import { CHARACTER_IDS, type CharacterId } from './protocol';

// The six pickable characters (docs/phase-2.md); their sprite sheets are `char_<id>` in assets/manifest.json.
// The id list lives in protocol.ts so the server can check it too.
export const CHARACTERS = CHARACTER_IDS.map((id) => ({ id }));

export type { CharacterId };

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
