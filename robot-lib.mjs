/* Shared helpers for the shop readers: polite fetching, numbers, names. No dependencies. */
export const UA = 'Mozilla/5.0 (compatible; MehsulBazasiBot/1.0; +https://gundeminfo.github.io/kod-yaddasim/)';
export const sleep = ms => new Promise(r => setTimeout(r, ms));

/* one request at a time per shop, a short pause between them, three tries on a failure */
export async function get(url, {json = false, headers = {}, pause = 700, tries = 3} = {}){
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      await sleep(i ? 2000 * i : pause);
      const r = await fetch(url, {headers: {'user-agent': UA, 'accept-language': 'az,en;q=0.8', ...headers}, redirect: 'follow'});
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(r.status + ' ' + url);
      return json ? await r.json() : await r.text();
    } catch (e) { last = e; }
  }
  throw last;
}

/* robots.txt: the paths a shop asks robots to leave alone */
const robotsCache = new Map();
export async function allowed(url){
  const u = new URL(url);
  if (!robotsCache.has(u.origin)) {
    let rules = [];
    try {
      const txt = await get(u.origin + '/robots.txt', {pause: 0, tries: 1}) || '';
      let mine = false;
      for (const raw of txt.split(/\r?\n/)) {
        const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
        const [k, ...rest] = line.split(':'); const v = rest.join(':').trim();
        if (/^user-agent$/i.test(k)) mine = v === '*' || /mehsul/i.test(v);
        else if (mine && /^disallow$/i.test(k) && v) rules.push(v);
        else if (mine && /^allow$/i.test(k) && v) rules.push('!' + v);
      }
    } catch (e) {}
    robotsCache.set(u.origin, rules);
  }
  const path = u.pathname + u.search;
  let verdict = true, len = -1;
  for (const r of robotsCache.get(u.origin)) {
    const allow = r.startsWith('!'), p = allow ? r.slice(1) : r;
    const re = new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (re.test(path) && p.length > len) { verdict = allow; len = p.length; }
  }
  return verdict;
}
export async function page(url, opts){
  if (!await allowed(url)) throw new Error('robots.txt disallows ' + url);
  return get(url, opts);
}

/* "2,99 ₼" -> 2.99 */
export const num = s => {
  if (s == null) return null;
  if (typeof s === 'number') return isFinite(s) ? Math.round(s * 100) / 100 : null;
  const m = String(s).replace(/\s+/g, '').replace(/,(\d{1,2})(?!\d)/, '.$1').replace(/,/g, '').match(/\d+(\.\d+)?/);
  return m ? Math.round(parseFloat(m[0]) * 100) / 100 : null;
};
export const decode = s => String(s ?? '')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/\s+/g, ' ').trim();
export const norm = s => String(s ?? '').toLocaleLowerCase('az')
  .replace(/i\u0307/g, 'i').replace(/ə/g, 'e').replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ç/g, 'c')
  .replace(/ğ/g, 'g').replace(/ö/g, 'o').replace(/ü/g, 'u').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\s+/g, ' ').trim();
export const slug = s => norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
export const isKg = s => /\bk[qg]\b|\bkilo|\bceki/.test(norm(s));
/* one item as the app reads it */
export function item(id, name, r, s, extra = {}){
  r = num(r); s = num(s);
  if (r == null && s != null) { r = s; s = null; }
  if (s != null && r != null && s >= r) s = null;
  return {id: String(id), name: decode(name), r, s, unit: extra.unit || (isKg(name) ? 'kq' : 'ed'), img: extra.img || '', code: extra.code ? String(extra.code) : ''};
}
/* sweets words, for shops whose category tree we cannot narrow down */
export const SWEET = /sirniyyat|sokolad|konfet|karamel|karovka|korovka|iris|vafli|vafel|peceny|biskvit|kreker|tort|keks|rulet|zefir|marmelad|lokum|halva|pastila|draje|jele|jelibon|saqqiz|baton|pryanik|kruassan|sufle|chocolate|candy|cookie|wafer|biscuit|gum/;

/* Shops that sell online only through Wolt. Wolt's own web page reads the same public catalogue:
   a venue's category tree, then each category's items, 50 at a time (page_token for the next).
   Prices come in qəpik; an item on sale has original_price above price; weighed items are per kg.
   One Bakı branch stands for the chain; the first branch on the list that answers is used. */
const API = 'https://consumer-api.wolt.com/consumer-api/consumer-assortment/v1/venues/slug/';
const SWEET_CAT = /sirniyyat|sokolad|konfet|pecen|vafli|tort|keks|rulet|biskvit|saqqiz|desert|marmelad|zefir|lokum|halva|sweets|chocolate|candy|cookie|confection|qennadi|nogul|karamel|jelibon|kruassan/;
const NOT_CAT = /^seker$|dondurma|icki|kofe|cay\b|^bal$|murebbe|^cem$|kakao|isti sokolad|donmus|^meyve$|^terevez|meyve ve terevez|endirim|sudlu desert/;
const HEAD = {accept: 'application/json', origin: 'https://wolt.com', referer: 'https://wolt.com/'};

/* All Wolt shops share one queue. Wolt answers 429 when it is asked too often: then the robot waits as long as
   it is told (Retry-After), or 1, 2, 4 minutes. If that does not help it leaves Wolt alone for the rest of this run;
   the next run of the day asks again, only for the shops that are still missing. */
export const WOLT = {pause: 2200, waits: [60e3, 120e3, 240e3], maxWait: 300e3, blocked: false, next: 0, limited: 0};
export class WoltLimit extends Error {}
async function woltGet(url){
  for (let i = 0, fails = 0; ; ) {
    if (WOLT.blocked) throw new WoltLimit('Wolt limiti (429), növbəti işləmədə yenidən yoxlanacaq');
    const wait = WOLT.next - Date.now(); if (wait > 0) await sleep(wait);
    WOLT.next = Date.now() + WOLT.pause;
    let r;
    try { r = await fetch(url, {headers: {'user-agent': UA, 'accept-language': 'az,en;q=0.8', ...HEAD}, redirect: 'follow'}); }
    catch (e) { if (++fails >= 3) throw e; await sleep(WOLT.pause * 2 * fails); continue; }
    if (r.status === 404) return null;
    if (r.status === 429) {
      WOLT.limited++;
      if (i >= WOLT.waits.length) { WOLT.blocked = true; continue; }
      const asked = parseFloat(r.headers.get('retry-after')) * 1000;
      await sleep(Math.min(WOLT.maxWait, asked > 0 ? asked : WOLT.waits[i])); i++;
      continue;
    }
    if (!r.ok) { if (++fails >= 3) throw new Error(r.status + ' ' + url); await sleep(WOLT.pause * 2 * fails); continue; }
    return r.json();
  }
}

/* "Şirniyyat, Çərəz və Qənnadi" is one section in some shops: its crisps, nuts and dried fruit are left out */
const MIXED = /cerez|qelyanalti|snek/;
const NOT_SWEET_SUB = /cips|qargidali|tum(u|lar)?$|^findiq$|fistiq$|fistigi$|^badam$|^qoz$|cerez(ler)?$|^quru |xirtildayan corek|xircildayan corek|suski|sirinlesdirici|suxari/;
export function sweetCats(cats){
  const out = [];
  const walk = (list, inSweet, mixed) => {
    for (const c of list || []) {
      const n = norm(c.name || '').replace(/[^a-z0-9 ,&-]/g, '').trim();
      const subs = c.subcategories || [];
      if (n === 'seker' && subs.length) { walk(subs, false, false); continue; }   // sugar itself is not a sweet, noğul beside it is
      if (NOT_CAT.test(n)) continue;          // ice cream, honey, jam, cocoa drinks: not sweets here
      if (mixed && NOT_SWEET_SUB.test(n)) continue;
      const sweet = inSweet || SWEET_CAT.test(n);
      if (subs.length) walk(subs, sweet, mixed || (sweet && MIXED.test(n)));
      else if (sweet) out.push(c.slug);
    }
  };
  walk(cats, false, false);
  return [...new Set(out)];
}
/* "Kinder Bueno 43 qr" -> 43; null for "Laran 3 kq" and for names without a pack weight */
export function packGrams(name){
  const n = norm(name);
  if (/\d\s*k[qg]\b/.test(n)) return null;
  const m = [...n.matchAll(/(\d+(?:[.,]\d+)?)\s*(qram|gram|qr|gr|q|g)(?![a-z])/g)];
  return m.length ? parseFloat(m[m.length - 1][1].replace(',', '.')) : null;
}
/* Wolt shows a per-kilo comparison price next to packed goods too, so "unit_price in kilograms" alone does not mean
   the item is sold by weight. It is, when Wolt says so, or when the per-kilo price is the price itself. */
export function woltItem(i){
  const up = i.unit_price || null, cfg = i.sell_by_weight_config || null, perKg = !!up && up.unit === 'kilogram';
  const w = !!cfg || (perKg && (up.price != null ? up.price === i.price : packGrams(i.name) == null));
  const now = cfg && cfg.price_per_kg ? cfg.price_per_kg : i.price;
  const was = w && perKg && up.original_price ? up.original_price : i.original_price;
  const r = (was && was > now ? was : now) / 100, s = was && was > now ? now / 100 : null;
  return item(i.id, i.name, r, s, {unit: w ? 'kq' : 'ed', img: (i.images && i.images[0] && i.images[0].url) || '', code: i.barcode_gtin || ''});
}
export function woltStore(venues){
  return async function collect({log, prefer}){
    let venue = null, tree = null;
    /* the branch read last time comes first, so prices of two branches are not taken for price changes */
    for (const v of prefer && venues.includes(prefer) ? [prefer, ...venues.filter(x => x !== prefer)] : venues) {
      /* asking the next branch only makes sense when this one is closed, not when Wolt itself says "slow down" */
      try { tree = await woltGet(API + v + '/assortment?language=az'); if (tree && tree.categories && sweetCats(tree.categories).length) { venue = v; break; } }
      catch (e) { if (e instanceof WoltLimit) throw e; log(v, e.message); }
    }
    if (!venue) throw new Error('heç bir filial cavab vermədi');
    const cats = sweetCats(tree.categories);
    log(venue, 'kateqoriyalar:', cats.join(', '));
    const all = new Map();
    for (const slug of cats) {
      let token = null, guard = 0;
      do {
        const url = API + venue + '/assortment/categories/slug/' + slug + '?language=az' + (token ? '&page_token=' + encodeURIComponent(token) : '');
        const j = await woltGet(url);
        if (!j) break;
        for (const i of j.items || []) if (i && i.id && i.price != null) all.set(i.id, woltItem(i));
        token = j.metadata && j.metadata.next_page_token;
      } while (token && ++guard < 60);
    }
    log('cəmi', all.size);
    const list = [...all.values()]; list.venue = venue;
    return list;
  };
}

/* goods that shops file under sweets although they are not: baking powder, food colour, sugar, crisps, pasta... */
const NOT_SWEET_NAME = /^la cusina (soda|vanil|kakao)|qida boyası|şəkər tozu|çay dəstgah|^lays |düyü çipsi|makaron|əriştə|stəkanı|\bsabun\b|vafelnıy plombir/;
export const isSweetName = name => !NOT_SWEET_NAME.test(String(name || '').toLocaleLowerCase('az'));
