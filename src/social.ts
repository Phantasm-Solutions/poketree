// The "My account" and "People" panels (HTML, so Arabic shapes and flips right-to-left natively).
// Accounts: membership number + mobile number, remembered on this phone by a token. Friends: one-way, added from
// the people online. Other players only ever see a name and a character; the numbers stay on your own screen.
import manifest from '../assets/manifest.json';
import { type Key, getLang, t } from './i18n';
import { nameText } from './names';
import type { Account, CharacterId, ClientMsg, Friend, Name, Player, ServerMsg } from './protocol';

const TOKEN_KEY = 'poketree.session';
const url = (p: string) => import.meta.env.BASE_URL + p;
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export interface SocialDeps {
  send(m: ClientMsg): void;
  online(): boolean;
  /** Everyone else in the world room right now. */
  players(): Player[];
  me(): { name: Name; char: CharacterId };
  openPicker(): void;
  /** Friends' account ids changed (the map colours their names). */
  onFriends(ids: Set<string>): void;
  toast(text: string): void;
}

let deps: SocialDeps;
let account: Account | null = null;
let friends: Friend[] = [];
let signingIn = false;
let error: Key | null = null;
let open: 'account' | 'people' | null = null;

/** A character's first idle frame, cropped from its sheet, `scale` times its size. */
export function avatar(char: CharacterId, scale = 1) {
  const sh = manifest.spritesheets[`char_${char}`];
  const s = document.createElement('span');
  s.className = 'avatar';
  s.style.cssText = `width:${sh.frameWidth * scale}px;height:${sh.frameHeight * scale}px;`
    + `background:url(${url(sh.path)}) 0 0 / ${sh.frameWidth * sh.columns * scale}px auto no-repeat`;
  return s;
}

const savedToken = () => {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
};
const saveToken = (token: string | null) => {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // storage blocked: signed in until the page closes
  }
};

export function initSocial(d: SocialDeps) {
  deps = d;
  el('me-btn').addEventListener('click', () => toggle('account'));
  el('people-btn').addEventListener('click', () => toggle('people'));
  el('sheet-close').addEventListener('click', () => toggle(null));
  document.addEventListener('keydown', (e) => e.key === 'Escape' && open && toggle(null));
  renderButtons();
}

export const closeSocial = () => toggle(null);

function toggle(which: typeof open) {
  open = which === open ? null : which;
  el('sheet').hidden = !open;
  if (open === 'account' && account) deps.send({ t: 'account' }); // fresh match counts
  render();
}

/** Messages from the world room. On every welcome the saved token signs this phone back in. */
export function onSocial(m: ServerMsg) {
  if (m.t === 'welcome') {
    const token = savedToken();
    if (token) deps.send({ t: 'auth', token });
  } else if (m.t === 'account') {
    account = m.me;
    signingIn = false;
    error = m.me ? null : m.error ? (`err_${m.error}` as Key) : null;
    if (m.me && m.token) saveToken(m.token);
    if (!m.me && !m.error) saveToken(null); // signed out, here or on the server
    if (!m.me) {
      friends = [];
      deps.onFriends(new Set());
    }
  } else if (m.t === 'friends') {
    const before = new Set(friends.map((f) => f.id));
    friends = m.list;
    const added = friends.filter((f) => !before.has(f.id));
    if (added.length === 1 && before.size + 1 === friends.length) deps.toast(t('friendAdded').replace('{name}', nameText(added[0].name)));
    deps.onFriends(new Set(friends.map((f) => f.id)));
  } else return;
  render();
}

/** Someone joined, left or changed: refresh the count and an open People panel. */
export function peopleChanged() {
  renderButtons();
  if (open === 'people') render();
}

/** Language switch, connection change, or my own look changed. */
export function render() {
  renderButtons();
  el('sheet-close').setAttribute('aria-label', t('close'));
  el('sheet-close').title = t('close');
  const body = el('sheet-body');
  if (!open) return body.replaceChildren();
  el('sheet-title').textContent = t(open === 'account' ? 'myAccount' : 'people');
  // keep a half-typed sign-in form when something else redraws the panel
  const typed = { member: el<HTMLInputElement>('in-member')?.value ?? '', phone: el<HTMLInputElement>('in-phone')?.value ?? '' };
  body.replaceChildren(...(open === 'account' ? accountView(typed) : peopleView()));
}

function renderButtons() {
  const { char } = deps.me();
  el('me-btn').replaceChildren(avatar(char));
  el('me-btn').setAttribute('aria-label', t('myAccount'));
  el('me-btn').title = t('myAccount');
  el('me-btn').classList.toggle('signed-in', !!account);
  const n = deps.online() ? deps.players().length : 0;
  el('people-btn').textContent = `👥 ${n}`;
  el('people-btn').setAttribute('aria-label', `${t('people')}: ${n} ${t('online')}`);
  el('people-btn').title = t('people');
}

function h<T extends HTMLElement = HTMLElement>(tag: string, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): T {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e as unknown as T;
}

function accountView(typed: { member: string; phone: string }): Node[] {
  const { name, char } = deps.me();
  const profile = h('div', { className: 'profile' }, avatar(char, 2),
    h('div', {}, h('div', { className: 'big-name', dir: 'auto' }, nameText(name)),
      h('button', { type: 'button', className: 'link', textContent: t('editLook'), onclick: () => (toggle(null), deps.openPicker()) })));
  if (account) {
    const since = new Intl.DateTimeFormat(getLang() === 'ar' ? 'ar-EG' : 'en-GB', { month: 'long', year: 'numeric' }).format(new Date(account.since));
    const row = (k: Key, v: string) => h('div', { className: 'row' }, h('span', { textContent: t(k) }), h('b', { textContent: v, dir: 'ltr' }));
    const tile = (k: Key, v: number) => h('div', { className: 'tile' }, h('b', { textContent: String(v) }), h('span', { textContent: t(k) }));
    return [profile,
      h('div', { className: 'card' }, row('memberNo', account.memberNo), row('mobile', account.phone), row('memberSince', since)),
      h('div', { className: 'tiles' }, tile('played', account.played), tile('won', account.won), tile('friendsCount', friends.length)),
      h('button', { type: 'button', className: 'secondary', textContent: t('signOut'), onclick: () => deps.send({ t: 'signout' }) })];
  }
  const online = deps.online();
  const member = h<HTMLInputElement>('input', { id: 'in-member', autocomplete: 'off', inputMode: 'text', maxLength: 20, value: typed.member, required: true, dir: 'ltr' });
  const phone = h<HTMLInputElement>('input', { id: 'in-phone', type: 'tel', autocomplete: 'tel', inputMode: 'tel', maxLength: 20, value: typed.phone, required: true, placeholder: '01xxxxxxxxx', dir: 'ltr' });
  const form = h('form', { className: 'card signin', onsubmit: (e: Event) => {
    e.preventDefault();
    if (!online || signingIn) return;
    signingIn = true;
    error = null;
    deps.send({ t: 'signin', member: member.value, phone: phone.value });
    render();
  } },
  h('h3', { textContent: t('signInTitle') }),
  h('label', { htmlFor: 'in-member', textContent: t('memberNo') }), member,
  h('label', { htmlFor: 'in-phone', textContent: t('mobile') }), phone,
  ...(error ? [h('p', { className: 'error', role: 'alert', textContent: t(error) })] : []),
  ...(!online ? [h('p', { className: 'note', textContent: t('offlineNote') })] : []),
  h('button', { type: 'submit', className: 'primary', disabled: !online || signingIn, textContent: t(signingIn ? 'signingIn' : 'signIn') }),
  h('p', { className: 'note', textContent: t('privacyNote') }));
  return [profile, h('p', { className: 'note', textContent: t('guestNote') }), form];
}

function peopleView(): Node[] {
  const here = deps.online() ? deps.players() : [];
  const byMember = new Map(here.filter((p) => p.m).map((p) => [p.m!, p]));
  const mine = new Set(friends.map((f) => f.id));
  const person = (char: CharacterId, name: Name, status: Node | null, action: Node | null) =>
    h('li', { className: 'person' }, avatar(char), h('div', { className: 'who' }, h('span', { className: 'name', dir: 'auto', textContent: nameText(name) }),
      ...(status ? [status] : [])), ...(action ? [action] : []));
  const status = (on: boolean) => h('span', { className: `status ${on ? 'on' : ''}`, textContent: t(on ? 'online' : 'offline') });
  const btn = (k: Key, cls: string, onclick: () => void) => h('button', { type: 'button', className: cls, textContent: t(k), onclick });

  const friendRows = friends
    .map((f) => ({ f, live: byMember.get(f.id) }))
    .sort((a, b) => Number(!!b.live) - Number(!!a.live))
    .map(({ f, live }) => person(live?.char ?? f.char, live?.name ?? f.name, status(!!live),
      btn('removeFriend', 'small secondary', () => deps.send({ t: 'friend', id: f.id, on: false }))));
  // everyone else here who isn't a friend (my own account on another phone left out)
  const others = here.filter((p) => !(p.m && (mine.has(p.m) || p.m === account?.id)));
  const otherRows = others.map((p) => person(p.char, p.name, p.m ? null : h('span', { className: 'status', textContent: t('guest') }),
    account && p.m ? btn('addFriend', 'small primary', () => deps.send({ t: 'friend', id: p.m!, on: true })) : null));
  const onlineFriends = friends.filter((f) => byMember.has(f.id)).length;

  return [
    h('h3', { textContent: `${t('friends')} · ${onlineFriends}/${friends.length}` }),
    account
      ? (friendRows.length ? h('ul', { className: 'people' }, ...friendRows) : h('p', { className: 'note', textContent: t('noFriends') }))
      : h('div', { className: 'card' }, h('p', { className: 'note', textContent: t('signInForFriends') }),
        btn('signIn', 'primary', () => toggle('account'))),
    h('h3', { textContent: `${t('onlineNow')} · ${others.length}` }),
    !deps.online() ? h('p', { className: 'note', textContent: t('offlineNote') })
      : otherRows.length ? h('ul', { className: 'people' }, ...otherRows) : h('p', { className: 'note', textContent: t('nobodyOnline') }),
  ];
}
