/**
 * iPhone / iPad launch screens (the picture iOS shows while the installed app starts).
 * Without these iOS shows a plain black screen. Images live in public/splash and are drawn by
 * scripts/splash-images.mjs to match the animated opening screen exactly (see LaunchScreen).
 * [CSS width, CSS height, pixel ratio]
 */
export const SPLASH_DEVICES: readonly [number, number, number][] = [
  [440, 956, 3], // iPhone 16 Pro Max, 17 Pro Max
  [420, 912, 3], // iPhone Air
  [402, 874, 3], // iPhone 16 Pro, 17, 17 Pro
  [430, 932, 3], // iPhone 14/15 Pro Max, 15/16 Plus
  [393, 852, 3], // iPhone 14/15 Pro, 15, 16
  [428, 926, 3], // iPhone 12/13 Pro Max, 14 Plus
  [390, 844, 3], // iPhone 12/13/14
  [375, 812, 3], // iPhone X/XS/11 Pro, 12/13 mini
  [414, 896, 3], // iPhone XS Max, 11 Pro Max
  [414, 896, 2], // iPhone XR, 11
  [414, 736, 3], // iPhone 6/7/8 Plus
  [375, 667, 2], // iPhone 6/7/8, SE 2nd/3rd gen
  [320, 568, 2], // iPhone SE 1st gen
  [1032, 1376, 2], // iPad Pro 13" (M4)
  [1024, 1366, 2], // iPad Pro 12.9"
  [834, 1210, 2], // iPad Pro 11" (M4)
  [834, 1194, 2], // iPad Pro 11"
  [820, 1180, 2], // iPad Air / iPad 10th gen
  [834, 1112, 2], // iPad Air 3rd gen
  [810, 1080, 2], // iPad 7th-9th gen
  [768, 1024, 2], // iPad mini 5, older iPads
  [744, 1133, 2], // iPad mini 6+
];

export const splashFile = (w: number, h: number, r: number, landscape: boolean) =>
  landscape ? `/splash/${h * r}x${w * r}.png` : `/splash/${w * r}x${h * r}.png`;

/** Next.js metadata entries (portrait for every device, landscape for iPads). */
export const appleStartupImages = SPLASH_DEVICES.flatMap(([w, h, r]) => {
  const base = `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${r})`;
  const portrait = { url: splashFile(w, h, r, false), media: `${base} and (orientation: portrait)` };
  return w >= 744 ? [portrait, { url: splashFile(w, h, r, true), media: `${base} and (orientation: landscape)` }] : [portrait];
});
