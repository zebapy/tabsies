// Fast checks for order.js: typed amounts, the order that goes in the share link, and reading links back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const o = createRequire(import.meta.url)("../order.js");
const sample = { i: [["Cheeseburger", 1319], ["Fries", 659]], f: [["Tax", 150], ["Promo credit", -500]], x: -350, v: "zebpykosz", t: "Burger night" };

test("a share link reads back as the same order", () => {
  assert.deepEqual(o.decodeOrder(o.encodeOrder(sample)), sample);
});

test("names with emoji, quotes and brackets survive the link", () => {
  const order = { ...sample, i: [['Fries "large" {extra} [salt] 🍟', 659]] };
  assert.deepEqual(o.decodeOrder(o.encodeOrder(order)), order);
});

test("a link cut off at any point reads as broken instead of as an order", () => {
  const full = o.encodeOrder(sample);
  for (let n = 1; n < full.length; n++) assert.equal(o.decodeOrder(full.slice(0, n)), null, `cut at ${n} of ${full.length}`);
});

test("a link with stray characters a chat app added reads as broken", () => {
  assert.equal(o.decodeOrder(o.encodeOrder(sample) + "%E2%80%A6"), null);
  assert.equal(o.decodeOrder(""), null);
});

test("a link without a way to pay or without items reads as broken", () => {
  assert.equal(o.decodeOrder(o.encodeOrder({ ...sample, v: undefined })), null);
  assert.equal(o.decodeOrder(o.encodeOrder({ ...sample, i: [] })), null);
  assert.equal(o.decodeOrder(o.encodeOrder({ ...sample, i: [["Fries", "6.59"]] })), null);
});

test("older links that only carry the fee total still read", () => {
  const old = { i: [["Fries", 659]], x: 120, v: "zeb" };
  assert.deepEqual(o.decodeOrder(o.encodeOrder(old)), old);
});

test("typed amounts are read as dollars, a percent, or not an amount", () => {
  assert.deepEqual(o.parseAmount("12.5", false), { cents: 1250 });
  assert.deepEqual(o.parseAmount("$5", false), { cents: 500 });
  assert.deepEqual(o.parseAmount("-$1.17", true), { cents: -117 });
  assert.deepEqual(o.parseAmount("", false), { cents: 0 });
  assert.deepEqual(o.parseAmount("-", false), { cents: 0 });
  assert.deepEqual(o.parseAmount("18%", true), { pct: 18 });
  assert.equal(o.parseAmount("18%", false), null, "items can't be a percent");
  assert.equal(o.parseAmount("abc", true), null);
  assert.equal(o.parseAmount("5.555", true), null);
});

test("a tip typed as 18% is 18% of the food, and follows the food as it changes", () => {
  const draft = { items: [{ name: "Burger", cents: 2000 }, { name: "Fries", cents: 1000 }], extras: [{ name: "Tip", cents: 0, raw: "18%" }] };
  o.settle(draft);
  assert.equal(draft.extras[0].cents, 540);
  draft.items.pop();
  o.settle(draft);
  assert.equal(draft.extras[0].cents, 360);
});

test("an amount that isn't one is flagged and adds nothing, instead of quietly becoming zero", () => {
  const draft = { items: [{ name: "Burger", cents: 2000, raw: "twenty" }], extras: [] };
  o.settle(draft);
  assert.equal(draft.items[0].invalid, true);
  assert.equal(draft.items[0].cents, 0);
});

test("a negative item counts as a discount in the link, so the link total matches the check page", () => {
  const draft = { items: [{ name: "Burger", cents: 2000 }, { name: "Promo credit", cents: -500 }], extras: [{ name: "Tax", cents: 150 }] };
  const order = o.orderFromDraft(draft);
  assert.deepEqual(order.i, [["Burger", 2000]]);
  assert.deepEqual(order.f, [["Tax", 150], ["Promo credit", -500]]);
  assert.equal(order.i.reduce((s, [, c]) => s + c, 0) + order.x, 1650);
});

test("negative items move to tax, fees and tip", () => {
  const credit = { name: "Promo credit", cents: -500 };
  const draft = { items: [{ name: "Burger", cents: 2000 }, credit], extras: [] };
  assert.deepEqual(o.moveDiscounts(draft), [credit]);
  assert.deepEqual(draft.items.map(i => i.name), ["Burger"]);
  assert.deepEqual(draft.extras, [credit]);
});

test("an item with a price but no name still goes in the link", () => {
  assert.deepEqual(o.orderFromDraft({ items: [{ name: " ", cents: 400 }], extras: [] }).i, [["Item", 400]]);
});

test("an email in a payment field isn't turned into a username", () => {
  assert.equal(o.looksLikeEmail("adam@example.com"), true);
  assert.equal(o.handleFrom("adam@example.com"), "");
  assert.equal(o.handleFrom("@zebpykosz"), "zebpykosz");
  assert.equal(o.handleFrom("https://paypal.me/AdamSmith"), "AdamSmith");
});
