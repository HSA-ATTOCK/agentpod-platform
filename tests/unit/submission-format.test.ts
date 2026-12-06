import assert from "node:assert/strict";
import { test } from "node:test";
import { fieldLabel, formatSubmission, newReference, sameSubmission, submissionKind, submissionMeta, submissionText, submissionTitle, visitorFields } from "../../src/lib/sites/submission-format";

test("turns field names into labels", () => {
  assert.equal(fieldLabel("customer_phone"), "Customer phone");
  assert.equal(fieldLabel("deliveryFee"), "Delivery fee");
  assert.equal(fieldLabel("email"), "Email");
});

test("orders fields: the person, other details, the order, then totals (total last)", () => {
  const rows = formatSubmission({
    total: "PKR 2,650",
    order: "2 x Chicken Karahi - PKR 2,400\n1 x Naan - PKR 100",
    address: "House 5, Street 2",
    delivery: "PKR 150",
    name: "Ali",
    phone: "+92 300 1234567",
    subtotal: "PKR 2,500",
    email: "ali@example.com",
  });
  assert.deepEqual(rows.map((r) => r.label), ["Name", "Phone", "Email", "Address", "Order", "Delivery", "Subtotal", "Total"]);
  assert.deepEqual(rows.find((r) => r.label === "Order")?.lines, ["2 x Chicken Karahi - PKR 2,400", "1 x Naan - PKR 100"]);
  assert.equal(rows.find((r) => r.label === "Total")?.emphasis, true);
  assert.equal(rows.find((r) => r.label === "Subtotal")?.emphasis, undefined);
  assert.deepEqual(rows.find((r) => r.label === "Phone")?.link, { href: "tel:+923001234567", kind: "phone" });
  assert.equal(rows.find((r) => r.label === "Email")?.link?.href, "mailto:ali@example.com");
});

test("reads order items sent as JSON", () => {
  const [row] = formatSubmission({ cart: JSON.stringify([{ name: "Biryani", qty: 2, price: "PKR 900" }, { title: "Lassi", quantity: 1 }]) });
  assert.deepEqual(row.lines, ["2 x Biryani - PKR 900", "1 x Lassi"]);
});

test("leaves ordinary text alone and skips empty fields", () => {
  const rows = formatSubmission({ message: "Hello [there]", company: "" });
  assert.deepEqual(rows, [{ label: "Message", value: "Hello [there]" }]);
});

test("doesn't link things that aren't an email or a phone number", () => {
  const rows = formatSubmission({ email: "javascript:alert(1)", phone: "call me maybe" });
  assert.equal(rows.every((r) => !r.link), true);
});

test("names the form and writes a plain-text version", () => {
  assert.equal(submissionKind("contact"), "Message");
  assert.equal(submissionKind("table_booking"), "Table booking");
  assert.equal(submissionTitle("order", "Spice Route"), "New order on Spice Route");
  const text = submissionText(formatSubmission({ name: "Ali", order: "2 x Karahi\n1 x Naan", total: "PKR 2,500" }));
  assert.equal(text, "Name: Ali\nOrder:\n  • 2 x Karahi\n  • 1 x Naan\nTotal: PKR 2,500");
});

test("Baba's own notes (_ref, _done) are kept apart from what the visitor sent", () => {
  const data = { name: "Ali", total: "PKR 900", _ref: "K7Q2MX", _done: "2026-12-06T10:00:00.000Z" };
  assert.deepEqual(formatSubmission(data).map((r) => r.label), ["Name", "Total"]);
  assert.deepEqual(submissionMeta(data), { reference: "K7Q2MX", doneAt: "2026-12-06T10:00:00.000Z" });
  assert.deepEqual(submissionMeta({ name: "Ali" }), { reference: null, doneAt: null });
  assert.deepEqual(visitorFields(data), { name: "Ali", total: "PKR 900" });
  assert.equal(submissionTitle("order", "Spice Route", "K7Q2MX"), "New order #K7Q2MX on Spice Route");
});

test("references are 6 easy-to-read characters", () => {
  for (let i = 0; i < 200; i++) assert.match(newReference(), /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(newReference(() => new Uint8Array([0, 1, 2, 3, 4, 30])), "ABCDE9");
});

test("the same form sent twice is recognised, a different one isn't", () => {
  const first = { name: "Ali", order: "2 x Karahi", _ref: "K7Q2MX" };
  assert.equal(sameSubmission(first, { name: "Ali", order: "2 x Karahi" }), true);
  assert.equal(sameSubmission(first, { name: "Ali", order: "3 x Karahi" }), false);
  assert.equal(sameSubmission(first, { name: "Ali", order: "2 x Karahi", notes: "extra" }), false);
});
