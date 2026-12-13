/**
 * Runs INSIDE the page (Chromium), after its scripts have run and it has been scrolled through.
 * Kept as plain JavaScript text so no build step can add helpers the page doesn't have.
 *
 * It turns the live page into a still copy:
 * - the finished HTML (what the visitor saw), styles added by scripts written out as text;
 * - scripts, inline event handlers, preloads and security headers removed (the copy needs none);
 * - every file the page uses (styles, pictures, icons, fonts, videos, documents) replaced by
 *   "baba-asset:<n>", every link to another page of the same site by "baba-page:<n>", every other
 *   link made absolute (so it still works from the copy);
 * - forms: ordinary ones post to Baba's form inbox; sign-in and payment forms are switched off.
 *
 * Returns { html, title, assets: [{url, kind}], pages: [url], forms: [{reason, id}] }.
 * `blockReason` is formBlockReason from replica-core.ts, passed in as text.
 */
export const SNAPSHOT_SCRIPT = (blockReasonSource: string) => `(() => {
  const blockReason = ${blockReasonSource};
  const host = location.hostname.replace(/^www\\./, "");
  const assets = [], assetIndex = new Map(), pages = [], pageIndex = new Map(), forms = [];
  const abs = (value, base) => {
    try {
      const u = new URL(value, base || document.baseURI);
      return u.protocol === "http:" || u.protocol === "https:" ? u : null;
    } catch { return null; }
  };
  const asset = (value, kind, base) => {
    if (!value || /^(data|blob|about|javascript):/i.test(value.trim()) || value.trim().startsWith("#")) return null;
    const u = abs(value.trim(), base);
    if (!u) return null;
    u.hash = "";
    const key = kind + " " + u.href;
    if (!assetIndex.has(key)) { assetIndex.set(key, assets.length); assets.push({ url: u.href, kind }); }
    return "baba-asset:" + assetIndex.get(key);
  };
  const FILE = /\\.(pdf|docx?|xlsx?|pptx?|zip|jpe?g|png|gif|webp|avif|svg|mp4|webm|mp3|ics|csv|txt)$/i;
  const page = (value) => {
    if (!value) return null;
    const raw = value.trim();
    if (!raw || raw.startsWith("#") || /^(mailto|tel|sms|javascript|data|blob):/i.test(raw)) return null;
    const u = abs(raw);
    if (!u) return null;
    if (u.hostname.replace(/^www\\./, "") !== host) return u.href;
    if (FILE.test(u.pathname)) return asset(u.href, "file");
    const hash = u.hash;
    u.hash = "";
    if (!pageIndex.has(u.href)) { pageIndex.set(u.href, pages.length); pages.push(u.href); }
    return "baba-page:" + pageIndex.get(u.href) + hash;
  };
  const css = (text, base) => text
    .replace(/@import\\s+(?:url\\(\\s*(["']?)([^"')\\s;]+)\\1\\s*\\)|(["'])([^"']+)\\3)/gi, (m, q, a, q2, b) => {
      const t = asset(a || b, "css", base);
      return t ? '@import url("' + t + '")' : m;
    })
    .replace(/url\\(\\s*(["']?)([^"')]*?)\\1\\s*\\)/gi, (m, q, ref) => {
      if (!ref || ref.startsWith("baba-asset:")) return m;
      const t = asset(ref, "file", base);
      return t ? 'url("' + t + '")' : m;
    });
  const srcset = (value, kind) => value.split(/,\\s+(?=\\S)/).map((part) => {
    const [u, ...rest] = part.trim().split(/\\s+/);
    const t = asset(u, kind);
    return [t || (abs(u) ? abs(u).href : u), ...rest].join(" ");
  }).join(", ");

  // Styles added by scripts (CSS-in-JS) live only in the style sheet object: write them out
  for (const style of Array.from(document.querySelectorAll("style"))) {
    try {
      const rules = style.sheet ? Array.from(style.sheet.cssRules).map((r) => r.cssText).join("\\n") : "";
      if (!rules) continue;
      let written = 0;
      try { const probe = new CSSStyleSheet(); probe.replaceSync(style.textContent); written = probe.cssRules.length; } catch {}
      if (style.sheet.cssRules.length > written) style.textContent = rules;
    } catch {}
  }
  for (const sheet of document.adoptedStyleSheets || []) {
    try {
      const s = document.createElement("style");
      s.textContent = Array.from(sheet.cssRules).map((r) => r.cssText).join("\\n");
      document.head.appendChild(s);
    } catch {}
  }

  // Lazy pictures: use the real picture, not the placeholder
  for (const img of Array.from(document.querySelectorAll("img"))) {
    const lazy = img.getAttribute("data-src") || img.getAttribute("data-lazy-src") || img.getAttribute("data-original");
    const src = img.getAttribute("src") || "";
    if (lazy && (!src || src.startsWith("data:"))) img.setAttribute("src", lazy);
    const lazySet = img.getAttribute("data-srcset") || img.getAttribute("data-lazy-srcset");
    if (lazySet && !img.getAttribute("srcset")) img.setAttribute("srcset", lazySet);
    img.removeAttribute("loading");
  }

  // What the copy doesn't need
  for (const el of Array.from(document.querySelectorAll('script, noscript, base, link[rel~="preload"], link[rel~="modulepreload"], link[rel~="prefetch"], link[rel~="preconnect"], link[rel~="dns-prefetch"], link[rel="manifest"], meta[http-equiv]'))) {
    const equiv = (el.getAttribute("http-equiv") || "").toLowerCase();
    if (el.tagName === "META" && equiv !== "content-security-policy" && equiv !== "refresh") continue;
    el.remove();
  }
  for (const el of Array.from(document.querySelectorAll("*"))) {
    for (const attr of Array.from(el.attributes)) {
      if (/^on/i.test(attr.name) || attr.name === "integrity" || attr.name === "nonce") el.removeAttribute(attr.name);
    }
  }

  // Files
  for (const link of Array.from(document.querySelectorAll("link[href]"))) {
    const rel = (link.getAttribute("rel") || "").toLowerCase();
    if (rel.includes("stylesheet")) { const t = asset(link.getAttribute("href"), "css"); if (t) link.setAttribute("href", t); link.removeAttribute("crossorigin"); }
    else if (/icon|apple-touch/.test(rel)) { const t = asset(link.getAttribute("href"), "file"); if (t) link.setAttribute("href", t); }
    else if (rel === "canonical" || rel === "alternate") { const u = abs(link.getAttribute("href")); if (u) link.setAttribute("href", u.href); }
  }
  for (const el of Array.from(document.querySelectorAll("img[src], source[src], video[src], audio[src], input[type=image][src], track[src], embed[src]"))) {
    const kind = /VIDEO|AUDIO|SOURCE|TRACK/.test(el.tagName) && !el.closest("picture") ? "media" : "file";
    const t = asset(el.getAttribute("src"), kind);
    if (t) el.setAttribute("src", t);
  }
  for (const el of Array.from(document.querySelectorAll("img[srcset], source[srcset]"))) el.setAttribute("srcset", srcset(el.getAttribute("srcset"), "file"));
  for (const el of Array.from(document.querySelectorAll("video[poster]"))) { const t = asset(el.getAttribute("poster"), "file"); if (t) el.setAttribute("poster", t); }
  for (const el of Array.from(document.querySelectorAll("image, use"))) {
    for (const name of ["href", "xlink:href"]) {
      const v = el.getAttribute(name);
      if (v && !v.startsWith("#")) { const t = asset(v, "file"); if (t) el.setAttribute(name, t + (v.includes("#") ? v.slice(v.indexOf("#")) : "")); }
    }
  }
  for (const el of Array.from(document.querySelectorAll("iframe[src], object[data]"))) {
    const name = el.tagName === "OBJECT" ? "data" : "src";
    const u = abs(el.getAttribute(name));
    if (u) el.setAttribute(name, u.href);
  }
  for (const style of Array.from(document.querySelectorAll("style"))) style.textContent = css(style.textContent);
  for (const el of Array.from(document.querySelectorAll("[style]"))) {
    const v = el.getAttribute("style");
    if (/url\\(/i.test(v)) el.setAttribute("style", css(v));
  }

  // Links
  for (const a of Array.from(document.querySelectorAll("a[href], area[href]"))) {
    const t = page(a.getAttribute("href"));
    if (t) a.setAttribute("href", t);
  }

  // Forms
  let n = 0;
  for (const form of Array.from(document.querySelectorAll("form"))) {
    n++;
    const fields = Array.from(form.querySelectorAll("input, select, textarea")).map((f) => ({
      type: f.tagName === "INPUT" ? (f.getAttribute("type") || "text") : f.tagName.toLowerCase(),
      name: f.getAttribute("name") || f.id || "",
      autocomplete: f.getAttribute("autocomplete") || "",
    }));
    const searchOnly = fields.every((f) => /^(search|hidden|submit|button)$/.test(f.type)) || form.getAttribute("role") === "search";
    const reason = blockReason(fields);
    const id = form.id || form.getAttribute("name") || "form-" + n;
    if (reason) {
      form.removeAttribute("action");
      form.setAttribute("data-baba-blocked", reason);
      form.setAttribute("onsubmit", "return false");
      // Looks the same, but can't send anything: no address, no field names, buttons that don't submit
      for (const f of Array.from(form.querySelectorAll("input, select, textarea"))) {
        f.removeAttribute("name");
        f.setAttribute("autocomplete", "off");
        if ((f.getAttribute("type") || "").toLowerCase() === "submit") f.setAttribute("type", "button");
      }
      for (const b of Array.from(form.querySelectorAll("button"))) b.setAttribute("type", "button");
      forms.push({ reason, id });
      continue;
    }
    if (searchOnly) {
      const u = abs(form.getAttribute("action") || location.href);
      if (u) form.setAttribute("action", u.href);
      continue;
    }
    form.setAttribute("action", "__BABA_FORM_ENDPOINT__");
    form.setAttribute("method", "post");
    form.removeAttribute("enctype");
    let k = 0;
    for (const f of Array.from(form.querySelectorAll("input, select, textarea"))) {
      k++;
      if (!f.getAttribute("name") && !/^(submit|button|reset|image)$/i.test(f.getAttribute("type") || "")) f.setAttribute("name", f.id || "field-" + k);
    }
    const hidden = (name, value) => { const i = document.createElement("input"); i.type = "hidden"; i.name = name; i.value = value; form.prepend(i); };
    hidden("_form", id.slice(0, 60));
    const pot = document.createElement("input");
    pot.type = "text"; pot.name = "_gotcha"; pot.tabIndex = -1; pot.autocomplete = "off";
    pot.setAttribute("aria-hidden", "true"); pot.setAttribute("style", "position:absolute;left:-9999px;width:1px;height:1px;opacity:0");
    form.appendChild(pot);
    forms.push({ reason: null, id });
  }

  const doctype = document.doctype ? "<!DOCTYPE " + document.doctype.name + ">" : "<!DOCTYPE html>";
  return { html: doctype + "\\n" + document.documentElement.outerHTML, title: document.title, assets, pages, forms };
})()`;
