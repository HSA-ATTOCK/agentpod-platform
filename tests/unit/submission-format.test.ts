import assert from "node:assert/strict";
import { test } from "node:test";
import { fieldLabel, formatSubmission, submissionKind, submissionText, submissionTitle } from "../../src/lib/sites/submission-format";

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
