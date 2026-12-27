// The letters of Rivhit's papers. A phone has neither David nor Arial: David Libre and Arimo (the widths of Arial) stand in
// for them. Only this page loads them. Licences: fonts/LICENSES.txt.
import localFont from "next/font/local";

const davidH = localFont({ src: "./fonts/david-libre-hebrew-700-normal.woff2", weight: "700", display: "block", adjustFontFallback: false, preload: false, variable: "--paper-david-h", declarations: [{ prop: "unicode-range", value: "U+0307-0308, U+0590-05FF, U+200C-2010, U+20AA, U+25CC, U+FB1D-FB4F" }] });
const davidL = localFont({ src: "./fonts/david-libre-latin-700-normal.woff2", weight: "700", display: "block", adjustFontFallback: false, preload: false, variable: "--paper-david-l", declarations: [{ prop: "unicode-range", value: "U+0000-00FF, U+2000-206F, U+20AC, U+2122" }] });
const arialH = localFont({ src: [{ path: "./fonts/arimo-hebrew-400-normal.woff2", weight: "400" }, { path: "./fonts/arimo-hebrew-700-normal.woff2", weight: "700" }], display: "block", adjustFontFallback: false, preload: false, variable: "--paper-arial-h", declarations: [{ prop: "unicode-range", value: "U+0307-0308, U+0590-05FF, U+200C-2010, U+20AA, U+25CC, U+FB1D-FB4F" }] });
const arialL = localFont({ src: [{ path: "./fonts/arimo-latin-400-normal.woff2", weight: "400" }, { path: "./fonts/arimo-latin-700-normal.woff2", weight: "700" }], display: "block", adjustFontFallback: false, preload: false, variable: "--paper-arial-l", declarations: [{ prop: "unicode-range", value: "U+0000-00FF, U+2000-206F, U+20AC, U+2122" }] });

export const paperFonts = [davidH, davidL, arialH, arialL].map((f) => f.variable).join(" ");
