"use client";

import { useLayoutEffect } from "react";

/**
 * Put on a page that should fill exactly the screen (Ask Baba): only its own panels scroll.
 * It marks <html data-fill-screen> while the page is showing. Next.js keeps pages you've left in the
 * document (hidden), so this can't be a CSS :has() rule: the hidden page would keep every other page
 * cut off at the screen's height. React runs the cleanup when the page is hidden, which removes the mark.
 */
// How many are showing (the loading placeholder and the page can briefly overlap)
let showing = 0;

export function FillScreen() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    showing += 1;
    root.dataset.fillScreen = "";
    return () => {
      showing -= 1;
      if (showing <= 0) {
        showing = 0;
        delete root.dataset.fillScreen;
      }
    };
  }, []);
  return null;
}
