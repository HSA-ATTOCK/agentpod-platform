import { test } from "node:test";
import assert from "node:assert/strict";
import nodemailer from "nodemailer";

// Errors go to Admin → Errors only: none is emailed, even with email set up and alerts on
test("an error is never emailed", async () => {
  process.env.ERROR_ALERTS = "on";
  process.env.GMAIL_USER = "baba-sender@example.test";
  process.env.GMAIL_APP_PASSWORD = "abcd efgh ijkl mnop";
  process.env.ERROR_ALERT_EMAIL = "owner@example.test";
  const sent: unknown[] = [];
  (nodemailer as unknown as { createTransport: () => unknown }).createTransport = () => ({
    sendMail: async (mail: unknown) => {
      sent.push(mail);
      return {};
    },
  });
  const { reportError } = await import("../../src/lib/monitoring/report-error");
  await reportError({ source: "server", message: "Test failure ABCDEF", route: "/api/test" });
  await reportError({ source: "baba-task", name: "Task failed", message: "Another one XYZQWE" });
  await reportError({ source: "browser", message: "Browser trouble QWERTY", url: "https://app.example.test/ask" });
  assert.equal(sent.length, 0);
});
