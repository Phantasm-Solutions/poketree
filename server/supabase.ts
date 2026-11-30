// Supabase over its REST API with the server-only service key (an environment variable on the server, never in the
// repo or on phones). Without the key (local dev) `db` is null and callers keep things in memory or only log them.

const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_KEY;

export const db = url && key ? { url, key } : null;

/** One REST call; throws on any error status. `prefer` is Supabase's Prefer header (return=representation, …). */
export async function rest<T = unknown>(path: string, init: { method?: string; body?: unknown; prefer?: string } = {}): Promise<T> {
  if (!db) throw new Error('no Supabase key');
  const res = await fetch(`${db.url}/rest/v1/${path}`, {
    method: init.method ?? 'GET',
    headers: {
      apikey: db.key, Authorization: `Bearer ${db.key}`, 'Content-Type': 'application/json',
      ...(init.prefer ? { Prefer: init.prefer } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (!res.ok) throw Object.assign(new Error(`${res.status} ${await res.text()}`), { status: res.status });
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

const clubIds = new Map<string, string>();
/** The clubs.id for a slug, looked up once. */
export async function clubId(slug: string): Promise<string> {
  if (!clubIds.has(slug)) {
    const rows = await rest<{ id: string }[]>(`clubs?slug=eq.${encodeURIComponent(slug)}&select=id`);
    if (!rows[0]) throw new Error(`no club ${slug}`);
    clubIds.set(slug, rows[0].id);
  }
  return clubIds.get(slug)!;
}
