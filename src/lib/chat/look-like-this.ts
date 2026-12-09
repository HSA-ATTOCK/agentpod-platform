/**
 * "Make it look like this": drop a screenshot or a sketch and Baba builds a matching web page.
 * Pure parts, so they can be tested without a browser.
 */

/** Pictures Baba's specialists can look at. */
export const LOOK_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const LOOK_ACCEPT = ".png,.jpg,.jpeg,.webp,.gif";
/** One picture at most this big (Claude reads images up to about this size well). */
export const LOOK_MAX_BYTES = 10 * 1024 * 1024;

/** What goes in the message box, ready to edit and send. */
export function lookLikeThisPrompt(count: number) {
  const pictures = count > 1 ? "the pictures I've attached" : "the picture I've attached";
  return `Make a web page that looks like ${pictures}: the same layout, sections, colours and style. Where it has example text, use my business's details. Then give me the preview link.`;
}

/** Splits dropped or picked files into pictures that can be used and a note about the rest. */
export function pickLookImages(files: readonly { name: string; type: string; size: number }[]) {
  const ok = files.filter((f) => LOOK_IMAGE_TYPES.includes(f.type) && f.size <= LOOK_MAX_BYTES).slice(0, 3);
  const skipped = files.length - ok.length;
  let note: string | null = null;
  if (ok.length === 0) note = "Choose a picture: a PNG, JPG, WebP or GIF screenshot or a photo of a sketch, up to 10 MB.";
  else if (skipped > 0) note = `${skipped} file${skipped === 1 ? " wasn't" : "s weren't"} added: only pictures up to 10 MB, three at most.`;
  return { ok, note };
}
