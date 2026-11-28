// Everything about the order that has to agree between the check page and the share link: reading typed
// amounts, turning the draft into the order that goes in the link, and reading a link back.
// The order lives in the link as #o=<base64url JSON>, so there's no database:
// { t: title, v: venmo, c: cashtag, p: paypal.me name, i: [[name, cents], ...], f: [[fee name, cents], ...], x: all fees in cents }
(function (root) {
  // "12", "12.5", "$12.50", "-$1.17" or "-1.17". A lone "-", "$" or "." is someone partway through typing.
  const DOLLARS = /^(-?)\s*\$?\s*(-?)(\d+(?:\.\d{0,2})?|\.\d{1,2})$/;
  const STARTED = /^-?\s*\$?\s*-?\.?$/;
  // "18%" or "18.5 %", only for tax, fees and tip, and worked out from the food subtotal.
  const PERCENT = /^(\d{1,2}(?:\.\d{1,2})?)\s*%$/;
  const TIP_NAME = /\b(tip|gratuity|propina)\b/i;

  // What a typed amount means: { cents }, { pct } or null when it isn't an amount.
  function parseAmount(text, allowPercent) {
    const s = String(text).trim();
    if (STARTED.test(s)) return { cents: 0 };
    const pct = s.match(PERCENT);
    if (pct) return allowPercent ? { pct: Number(pct[1]) } : null;
    const d = s.match(DOLLARS);
    if (!d) return null;
    const cents = Math.round(Number(d[3]) * 100);
    return { cents: d[1] || d[2] ? -cents : cents };
  }

  // Sets each entry's cents from what was typed in it. An entry the person hasn't typed in keeps its scanned
  // cents. A percent is of the food, so it follows the items as they change.
  function settle(draft) {
    const read = (entry, allowPercent) => {
      if (entry.raw === undefined) return Object.assign(entry, { invalid: false, pct: null });
      const amount = parseAmount(entry.raw, allowPercent);
      return Object.assign(entry, { invalid: !amount, pct: amount?.pct ?? null, cents: amount?.cents ?? 0 });
    };
    draft.items.forEach(i => read(i, false));
    draft.extras.forEach(x => read(x, true));
    const food = foodCents(draft);
    draft.extras.filter(x => x.pct !== null).forEach(x => { x.cents = Math.round(food * x.pct / 100); });
    return draft;
  }

  const foodCents = draft => draft.items.filter(i => i.cents > 0).reduce((s, i) => s + i.cents, 0);

  // Moves items with a negative price, like a promo credit, to tax, fees and tip, where discounts belong.
  // Returns the moved entries so the page can say so.
  function moveDiscounts(draft) {
    const moved = draft.items.filter(i => i.cents < 0);
    draft.items = draft.items.filter(i => !moved.includes(i));
    draft.extras.push(...moved);
    return moved;
  }

  // The tip entry, if there is one.
  const tipEntry = draft => draft.extras.find(x => TIP_NAME.test(x.name));

  // The order that goes in the link. The check page's totals add up this same order, so the two can't
  // disagree. A negative item counts as a discount even before it's moved.
  function orderFromDraft(draft) {
    const items = draft.items.filter(i => i.cents > 0).map(i => [i.name.trim() || "Item", i.cents]);
    const fees = [...draft.extras, ...draft.items.filter(i => i.cents < 0)]
      .filter(x => x.cents)
      .map(x => [x.name.trim() || (x.cents < 0 ? "Discount" : "Fee"), x.cents]);
    return { i: items, f: fees, x: fees.reduce((s, [, c]) => s + c, 0) };
  }

  // Accepts "@name", "$name" or a pasted profile link, and keeps only the characters a username can have.
  const cleanHandle = s => (s || "").trim().replace(/^.*(venmo\.com\/(u\/)?|cash\.app\/|paypal\.me\/)/i, "").replace(/[^A-Za-z0-9_-]/g, "");
  // "adam@example.com": a payment link built from it would point at someone else's page, so it's not a username.
  const looksLikeEmail = s => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test((s || "").trim());
  const handleFrom = s => looksLikeEmail(s) ? "" : cleanHandle(s);

  function encodeOrder(order) {
    const bytes = new TextEncoder().encode(JSON.stringify(order));
    let bin = "";
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  // Whether the text is one whole JSON object: every bracket closed by the last character and no string
  // left open. A link a chat app cut short fails this, since the closing "}" is the very last thing in it.
  function isWholeObject(text) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let k = 0; k < text.length; k++) {
      const ch = text[k];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") {
        depth--;
        if (depth < 0 || (depth === 0 && k < text.length - 1)) return false;
      }
    }
    return text[0] === "{" && depth === 0 && !inString;
  }

  const isText = v => typeof v === "string";
  const isCents = v => Number.isInteger(v);
  const isLine = (line, cents) => Array.isArray(line) && line.length === 2 && isText(line[0]) && cents(line[1]);

  // Only an order with the fields the friend page needs, each the right kind, counts as an order.
  function isOrder(o) {
    return o !== null && typeof o === "object" && !Array.isArray(o)
      && Array.isArray(o.i) && o.i.length > 0 && o.i.every(line => isLine(line, c => isCents(c) && c > 0))
      && (o.f === undefined || (Array.isArray(o.f) && o.f.every(line => isLine(line, isCents))))
      && (o.x === undefined || isCents(o.x))
      && (o.t === undefined || isText(o.t))
      && ["v", "c", "p"].every(k => o[k] === undefined || isText(o[k]))
      && ["v", "c", "p"].some(k => cleanHandle(o[k]));
  }

  // The order in a link, or null when the link is cut off or isn't one of ours.
  function decodeOrder(str) {
    // Base64 never leaves a single character over, so that length means characters are missing.
    if (!/^[A-Za-z0-9_-]+$/.test(str) || str.length % 4 === 1) return null;
    const bin = atob(str.replace(/-/g, "+").replace(/_/g, "/"));
    const text = new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
    if (!isWholeObject(text)) return null;
    const order = JSON.parse(text);
    return isOrder(order) ? order : null;
  }

  const api = { parseAmount, settle, foodCents, moveDiscounts, tipEntry, orderFromDraft, cleanHandle, looksLikeEmail, handleFrom, encodeOrder, decodeOrder };
  Object.assign(root, api);
  if (typeof module !== "undefined") module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
