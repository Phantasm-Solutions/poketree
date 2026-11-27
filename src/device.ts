// A random id for this phone, kept like the character pick. It is not an account and holds nothing personal:
// it lets a dropped player back into their match and tells the two players of a saved match apart.
const KEY = 'poketree.device';
let fallback = '';

export function deviceId(): string {
  try {
    const id = localStorage.getItem(KEY);
    if (id) return id;
    const made = crypto.randomUUID();
    localStorage.setItem(KEY, made);
    return made;
  } catch {
    // storage blocked: one id for this visit
    return (fallback ||= crypto.randomUUID());
  }
}
