import assert from "node:assert/strict";
import { test } from "node:test";
import { flattenShopifyOrders, SHOPIFY_ORDER_ITEMS, SHOPIFY_ORDER_PAGE, SHOPIFY_QUERIES } from "../../src/lib/integrations/native-tools";

const money = (amount: string) => ({ shopMoney: { amount, currencyCode: "GBP" } });

test("shopify orders: one flat row per order with what an analysis needs to include or exclude it", () => {
  const rows = flattenShopifyOrders([
    {
      name: "#1187",
      createdAt: "2026-11-09T10:00:00Z",
      cancelledAt: null,
      test: false,
      tags: ["wholesale"],
      displayFinancialStatus: "PARTIALLY_REFUNDED",
      displayFulfillmentStatus: "FULFILLED",
      subtotalPriceSet: money("48.00"),
      totalDiscountsSet: money("4.80"),
      totalShippingPriceSet: money("0.00"),
      totalPriceSet: money("43.20"),
      totalRefundedSet: money("9.00"),
      shippingAddress: { countryCodeV2: "IE" },
      customer: { email: "jo@mail.example" },
      lineItems: { pageInfo: { hasNextPage: false }, nodes: [{ title: "Rye & Caraway Kit", quantity: 2, originalUnitPriceSet: money("24.00") }] },
    },
    { name: "#1188", createdAt: "2026-11-10T10:00:00Z", cancelledAt: "2026-11-10T12:00:00Z", test: true, lineItems: { pageInfo: { hasNextPage: true }, nodes: [] } },
  ]);
  assert.deepEqual(rows[0], {
    order: "#1187",
    created: "2026-11-09T10:00:00Z",
    financial_status: "PARTIALLY_REFUNDED",
    fulfillment_status: "FULFILLED",
    cancelled_at: null,
    test: false,
    tags: ["wholesale"],
    currency: "GBP",
    subtotal: 48,
    discounts: 4.8,
    shipping: 0,
    total: 43.2,
    refunded: 9,
    country: "IE",
    customer_email: "jo@mail.example",
    items: [{ title: "Rye & Caraway Kit", qty: 2, unit_price: 24 }],
  });
  // Cancelled and test orders are visible (so they can be excluded), missing money is null (not 0),
  // and an order with more line items than were fetched says so.
  assert.equal(rows[1].cancelled_at, "2026-11-10T12:00:00Z");
  assert.equal(rows[1].test, true);
  assert.equal(rows[1].total, null);
  assert.match(String(rows[1].more_items), new RegExp(`first ${SHOPIFY_ORDER_ITEMS} line items`));
});

test("shopify orders query: pages with a cursor, asks for refunds, cancellations and prices, and stays under Shopify's cost limit", () => {
  const q = SHOPIFY_QUERIES.orders;
  for (const field of ["after:$after", "pageInfo{hasNextPage endCursor}", "cancelledAt", " test ", "totalRefundedSet", "subtotalPriceSet", "totalDiscountsSet", "totalShippingPriceSet", "countryCodeV2", "originalUnitPriceSet", `lineItems(first:${SHOPIFY_ORDER_ITEMS})`]) {
    assert.ok(q.includes(field), `orders query is missing ${field}`);
  }
  // Shopify refuses a query whose requested cost is over 1,000: a connection costs 2 + first and each object 1.
  // Per order: customer + shippingAddress (2), five money sets with shopMoney (10), the line items connection
  // (2 + items) and each item's price set with shopMoney (2 per item), plus pageInfo objects.
  const perOrder = 2 + 10 + (2 + SHOPIFY_ORDER_ITEMS) + 2 * SHOPIFY_ORDER_ITEMS + 1;
  const cost = 2 + SHOPIFY_ORDER_PAGE + 1 + SHOPIFY_ORDER_PAGE * perOrder;
  assert.ok(cost < 1000, `requested cost ${cost} is too high`);
  for (const resource of ["products", "customers", "inventory"]) {
    assert.ok(SHOPIFY_QUERIES[resource].includes("after:$after") && SHOPIFY_QUERIES[resource].includes("endCursor"), resource);
  }
});
