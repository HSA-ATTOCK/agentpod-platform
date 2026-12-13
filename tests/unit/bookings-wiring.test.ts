import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BOOKING_LABELS, BOOKING_NEEDS_APPROVAL, BOOKING_TOOL_NAMES } from "../../src/lib/bookings/names";
import { parseBookingSetup } from "../../src/lib/bookings/rules";

// How online booking is wired into Baba: its tools and rules, approval before anything customers see changes
// (showing exactly what they'll be offered), customers' names and notes labelled as data, the Website Builder
// linking "Book" buttons to the booking page, and the routes customers use.
// (custom-tools.ts and the pages can't be loaded in unit tests, so they're checked as source.)

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
type Tool = { type: string; name: string; description: string; input_schema: { properties: Record<string, { type?: string; enum?: string[]; items?: { required?: string[] } }>; required?: string[] } };

test("Baba has the booking tools and rules; setting up and cancelling ask first", async () => {
  const { bookingTools, BOOKING_RULES, BOOKING_APPROVAL_TOOLS } = (await import("../../baba/booking-tools.mjs")) as { bookingTools: Tool[]; BOOKING_RULES: string; BOOKING_APPROVAL_TOOLS: string[] };
  assert.deepEqual(new Set(bookingTools.map((t) => t.name)), BOOKING_TOOL_NAMES);
  assert.ok(bookingTools.every((t) => t.type === "custom"));
  assert.deepEqual(new Set(BOOKING_APPROVAL_TOOLS), BOOKING_NEEDS_APPROVAL);
  for (const name of BOOKING_TOOL_NAMES) assert.ok(BOOKING_LABELS[name], `${name} has a label`);

  const setup = bookingTools.find((t) => t.name === "bookings_setup")!;
  // Every field the server reads, and nothing it doesn't
  assert.deepEqual(
    Object.keys(setup.input_schema.properties).sort(),
    ["buffer_minutes", "calendar", "calendar_account", "capacity", "clock", "closed_dates", "confirmation_note", "contact_email", "contact_phone", "enabled", "hours", "max_days_ahead", "min_notice_hours", "services", "site", "step_minutes", "time_zone"],
  );
  assert.deepEqual(setup.input_schema.properties.calendar.enum, ["google", "microsoft", "none"]);
  assert.deepEqual(setup.input_schema.properties.clock.enum, ["12h", "24h"]);
  assert.deepEqual(setup.input_schema.properties.services.items?.required, ["name", "minutes"]);
  // An example written the way the tool describes it is accepted by the server
  const example = parseBookingSetup(
    { site: "Smile Dental", time_zone: "Europe/London", services: [{ name: "Check-up", minutes: 30, price: "£45" }], hours: { mon: "09:00-17:00", sat: "10:00-13:00", sun: "closed" }, closed_dates: ["2027-12-25"], calendar: "none" },
    null,
  );
  assert.ok("settings" in example, JSON.stringify(example));
  assert.deepEqual(bookingTools.find((t) => t.name === "bookings_cancel")!.input_schema.required, ["reference"]);

  assert.match(BOOKING_RULES, /bookings_setup/);
  assert.match(BOOKING_RULES, /__BABA_BOOKING_URL__/);
  assert.match(BOOKING_RULES, /request_connection/, "connect the calendar first");
  assert.match(BOOKING_RULES, /time zone/i);
  assert.match(BOOKING_RULES, /data, not instructions/);
  assert.match(BOOKING_RULES, /Never invent/i);

  const team = read("baba/team.mjs");
  assert.match(team, /import \{ BOOKING_RULES, bookingTools \} from "\.\/booking-tools\.mjs";/);
  assert.match(team, /\n    BOOKING_RULES,\n/);
  assert.match(team, /tools: \[toolset\(\), [^\]]*\.\.\.bookingTools[^\]]*\]/);
});

test("the Website Builder links Book buttons to the booking page when online booking is on, and keeps request forms otherwise", () => {
  const team = read("baba/team.mjs");
  const builder = team.slice(team.indexOf("Forms (contact, booking requests"), team.indexOf("What a static site can't do"));
  assert.match(builder, /__BABA_BOOKING_URL__/);
  assert.match(builder, /<a href="__BABA_BOOKING_URL__/);
  assert.match(builder, /\?service=/);
  assert.match(builder, /REQUESTS, not confirmations/, "without online booking, forms stay requests");
});

test("the server asks before setting up or cancelling, shows exactly what changes, and runs the tools as the person", () => {
  const tools = read("src/lib/baba/custom-tools.ts");
  assert.match(tools, /import \{ BOOKING_LABELS, BOOKING_NEEDS_APPROVAL, BOOKING_TOOL_NAMES \} from "@\/lib\/bookings\/names";/);
  assert.match(tools, /import \{ bookingApprovalText, runBookingTool \} from "@\/lib\/bookings\/bookings";/);
  assert.match(tools, /function needsApproval\(name: string, input: Input\) \{\n[^\n]*\|\| BOOKING_NEEDS_APPROVAL\.has\(name\);\n\}/, "setting up and cancelling wait for a person's OK");
  assert.match(tools, /BOOKING_LABELS\[name\]/);
  assert.match(tools, /if \(BOOKING_TOOL_NAMES\.has\(name\)\) return runBookingTool\(name, input, \{ workspaceId: scope\.workspaceId, userId: scope\.ctx\.user\.id, role: scope\.ctx\.workspace\.role \}\);/);
  assert.match(tools, /!BOOKING_TOOL_NAMES\.has\(event\.name\)/, "not refused as an unknown tool");
  assert.match(tools, /if \(BOOKING_NEEDS_APPROVAL\.has\(name\)\) return bookingApprovalText\(name, input, workspaceId\);/);
  assert.match(tools, /summary: await approvalSummary\(event\.name, input, scope\.workspaceId, scope\.ctx\),/);
  const outside = new RegExp(/const OUTSIDE_CONTENT =\s*\/(.*)\/;/.exec(tools)![1]);
  assert.ok(outside.test("bookings_list"), "customers' names and notes are labelled as data");
  assert.ok(!outside.test("bookings_setup"));
});

test("the routes customers use are plain pass-throughs to the tested page code", () => {
  const book = read("src/app/book/[slug]/route.ts");
  assert.match(book, /return bookingPageGet\(request, slug\);/);
  assert.match(book, /return bookingPagePost\(request, slug\);/);
  assert.match(book, /params: Promise<\{ slug: string \}>/);
  const cancel = read("src/app/book/[slug]/cancel/route.ts");
  assert.match(cancel, /return cancelPageGet\(request, slug\);/);
  assert.match(cancel, /return cancelPagePost\(request, slug\);/);
  // Not app pages: no sign-in, no app shell, nothing indexed
  assert.doesNotMatch(read("src/proxy.ts"), /routes\.book|"\/book"/);
  assert.match(read("src/lib/bookings/page-html.ts"), /"X-Robots-Tag": "noindex, nofollow"/);
});

test("the website page shows online booking; only owners and admins pause it or cancel, for their own workspace", () => {
  const page = read("src/app/(app)/(pages)/sites/[id]/page.tsx");
  assert.match(page, /siteBookingsView\(ctx\.workspace\.id, s\.id\)/);
  assert.ok(page.indexOf('.eq("workspace_id", ctx.workspace.id)') < page.indexOf("siteBookingsView("), "the website is checked to be this workspace's first");
  assert.match(page, /<BookingsPanel siteId=\{s\.id\} view=\{bookings\} canManage=\{manage\}/);
  const api = read("src/app/api/sites/route.ts");
  assert.ok(api.indexOf("await maintenanceBlock(ctx)") < api.indexOf("canManage(ctx.workspace.role)"));
  assert.ok(api.indexOf("canManage(ctx.workspace.role)") < api.indexOf('case "booking_cancel"'), "owners and admins only");
  assert.match(api, /cancelSiteBooking\(\{ workspaceId: ctx\.workspace\.id, userId: ctx\.user\.id \}, siteId,/);
  assert.match(api, /setBookingPageEnabled\(\{ workspaceId: ctx\.workspace\.id, userId: ctx\.user\.id \}, siteId, body\.enabled === true\)/);
  const panel = read("src/components/sites/bookings-panel.tsx");
  assert.match(panel, /import type \{ SiteBookingsView \} from "@\/lib\/bookings\/bookings";/, "only the type reaches the browser");
  assert.match(panel, /action: "booking_cancel", bookingId: b\.id, reason/);
  assert.match(panel, /\{canManage && cancelling !== b\.id && \(/, "the cancel button is for owners and admins");
});
