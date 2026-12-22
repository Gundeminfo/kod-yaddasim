/* The permanent memory of discounts. From the month files it writes one file per year:
     data/promo/YYYY.json   {v, year, first, last, shops: {id: [firstDay, lastDay]}, items: {'store:id': [name, unit, barcode]},
                             runs: [['store:id', from, to, regular, sale, flags], ...]}
   Days are counted from 1 Jan 1970. A run is one discount of one product in one shop, filed under the year it began in.
   flags: 1 = it was already running on the first day the shop was read, 2 = it was still running on the last day.
   One discount = the days a product stays on sale without a break. These rules keep the count honest:
     - the product leaves the shop's list for up to 7 days (out of stock) and comes back at the same sale price: the same discount;
     - the sale price is missing for one day only and comes back the same: the same discount (a misread page);
     - the sale price changes by more than 5% while on sale: a new discount. */
export const dayNo = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / 864e5);
const yearOf = n => new Date(n * 864e5).getUTCFullYear();
export const GONE_DAYS = 7, BLINK_DAYS = 1, NEW_OFFER = 0.05;

/* one product's points [[day, r, s], ...] in order -> its discounts, up to the day `end` */
export function promoRuns(pts, end, start = -Infinity){
  const out = []; let cur = null, off = null;   // off: how the last break began, 'gone' or 'regular'
  for (let i = 0; i < pts.length; i++) {
    const [d, r, s] = pts[i], to = Math.min(end, i + 1 < pts.length ? pts[i + 1][0] - 1 : end);
    if (d > end || to < d) continue;
    const sale = r != null && s != null && s < r;
    if (!sale) { if (cur && !off) off = r == null ? 'gone' : 'regular'; else if (off === 'gone' && r != null) off = 'regular'; continue; }
    const gap = cur ? d - cur.to - 1 : 0, same = cur && Math.abs(s - cur.s) < 0.005;
    const joins = cur && (off === 'gone' ? gap <= GONE_DAYS && same : off === 'regular' ? gap <= BLINK_DAYS && same : Math.abs(s - cur.s) / cur.s <= NEW_OFFER);
    if (joins) { cur.to = to; if (s < cur.s) { cur.s = s; cur.r = r; } }
    else { cur = {from: d, to, r, s, flags: d <= start ? 1 : 0}; out.push(cur); }
    off = null;
  }
  for (const x of out) if (x.to >= end) x.flags |= 2;
  return out;
}

/* months: [{month, last, names, ev}], oldest first; latest: data/prices/latest.json; reads: shop -> last day it was read */
export function buildPromo(months, latest = {items: {}}, reads = {}){
  const items = new Map(), shops = {};
  let last = 0;
  for (const H of months) {
    const [y, m] = H.month.split('-').map(Number);
    last = Math.max(last, dayNo(y, m, H.last));
    for (const [d, st, id, r, s] of H.ev) {
      const day = dayNo(y, m, d), key = st + ':' + id;
      let t = items.get(key); if (!t) items.set(key, t = {st, id, name: '', pts: []});
      if (H.names[key]) t.name = H.names[key];
      t.pts.push([day, r, s]);
      const sh = shops[st] || (shops[st] = [day, day]); sh[0] = Math.min(sh[0], day);
    }
  }
  for (const st of Object.keys(shops)) shops[st][1] = Math.max(shops[st][0], Math.min(last, reads[st] || last));
  const years = new Map();
  const file = y => { let f = years.get(y); if (!f) years.set(y, f = {v: 1, year: y, first: last, last, shops, items: {}, runs: []}); return f; };
  for (const [key, t] of items) {
    t.pts.sort((a, b) => a[0] - b[0]);
    const now = (latest.items[t.st] || {})[t.id], [a, b] = shops[t.st];
    const info = [t.name || (now && now[0]) || '', now ? now[3] : '', now && /^\d{8,14}$/.test(now[5] || '') ? String(now[5]) : ''];
    for (const y of new Set(t.pts.filter(p => p[1] != null).map(p => yearOf(p[0])))) file(y).items[key] = info;
    for (const x of promoRuns(t.pts, b, a)) { const f = file(yearOf(x.from)); f.items[key] = info; f.runs.push([key, x.from, x.to, x.r, x.s, x.flags]); }
  }
  for (const f of years.values()) { f.runs.sort((p, q) => p[1] - q[1] || (p[0] < q[0] ? -1 : 1)); f.first = Math.min(...Object.values(shops).map(s => s[0])); }
  return years;
}
