/**
 * Admin → System health → Self-test: the parts that don't touch the network (run the steps one at a
 * time with a time limit, sum them up, the small test website it publishes and deletes again).
 */

/** ok: true passed, false failed, null not set up on this server (skipped). */
export type SelfTestResult = { name: string; ok: boolean | null; detail: string; ms: number };
export type SelfTestStep = { name: string; run: () => Promise<{ ok: boolean | null; detail: string }> };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Runs each step in turn (one failing never stops the rest) and times it. */
export async function runSteps(steps: SelfTestStep[], options: { timeoutMs: number; now?: () => number }): Promise<SelfTestResult[]> {
  const now = options.now ?? Date.now;
  const results: SelfTestResult[] = [];
  for (const step of steps) {
    const started = now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out: didn't finish within ${Math.max(1, Math.round(options.timeoutMs / 1000))} second(s).`)), options.timeoutMs);
    });
    try {
      const { ok, detail } = await Promise.race([step.run(), limit]);
      results.push({ name: step.name, ok, detail, ms: now() - started });
    } catch (error) {
      results.push({ name: step.name, ok: false, detail: message(error).slice(0, 500), ms: now() - started });
    } finally {
      clearTimeout(timer);
    }
  }
  return results;
}

export function summarizeSelfTest(results: SelfTestResult[]) {
  const ran = results.filter((r) => r.ok !== null);
  const failed = ran.filter((r) => r.ok === false).map((r) => r.name);
  const skipped = results.length - ran.length;
  const plural = (n: number) => (n === 1 ? "check" : "checks");
  if (failed.length) return { ok: false, failed, text: `${failed.length} of ${ran.length} ${plural(ran.length)} failed: ${failed.join(", ")}.` };
  return { ok: true, failed, text: `All ${ran.length} ${plural(ran.length)} passed${skipped ? ` (${skipped} not set up)` : ""}.` };
}

const page = (title: string, body: string) =>
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title}</title>
<style>body{font-family:system-ui,sans-serif;max-width:36rem;margin:2rem auto;padding:0 1rem;line-height:1.5}label{display:block;margin:.75rem 0}input,textarea{display:block;width:100%;padding:.5rem;font:inherit}button{padding:.5rem 1rem;font:inherit}</style>
</head>
<body>
${body}
</body>
</html>
`;

/** A tiny website: home → contact form → thank-you page. Lives for under a minute, then is deleted. */
export function selfTestSite(): { path: string; html: string }[] {
  return [
    {
      path: "index.html",
      html: page("Baba self-test", `<h1>Baba self-test</h1>\n<p>This page checks that publishing works. It is deleted again straight away.</p>\n<p><a href="contact.html">Contact form</a></p>`),
    },
    {
      path: "contact.html",
      html: page(
        "Contact - Baba self-test",
        `<h1>Contact</h1>
<form method="post" action="__BABA_FORM_ENDPOINT__">
<input type="hidden" name="_form" value="self-test">
<input type="hidden" name="_next" value="thank-you.html">
<input type="text" name="_gotcha" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px">
<label>Name <input name="name" required></label>
<label>Email <input type="email" name="email" required></label>
<label>Message <textarea name="message" required></textarea></label>
<button type="submit">Send</button>
</form>
<p><a href="index.html">Home</a></p>`,
      ),
    },
    { path: "thank-you.html", html: page("Thanks - Baba self-test", `<h1>Thanks!</h1>\n<p>Your message arrived.</p>\n<p><a href="index.html">Home</a></p>`) },
  ];
}
