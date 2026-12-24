// The two families of the site, from our own files. These are byte for byte the files
// that Google Fonts serves for Rubik and Assistant, so the site looks the same, but:
//
// * The build does not ask Google for them any more.
// * "₪" comes from the Hebrew file. Both families have the same sign there as in
//   their latin-ext file (compared pixel by pixel in every weight), and with Google's
//   ranges every page downloaded the two latin-ext files, 30 KB, for that one sign.
//
// Only the four files that every page needs are fetched early. The others come when a
// character of theirs is on the screen (a customer's name in Arabic or Russian).
//
// Each file is a family of its own, because next/font has one range per family. The
// order in `fontVariables` decides who draws a character that two files have: the
// order Google's style sheet gives them. Next wants every value written out here.
//
// Licence of both: SIL Open Font License 1.1, OFL.txt next to this file.
import localFont from "next/font/local";

const rubikLatin = localFont({
  src: "./rubik-latin.woff2", weight: "400 900", display: "swap", adjustFontFallback: false, variable: "--rubik-latin",
  declarations: [{ prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" }],
});
const rubikHebrew = localFont({
  src: "./rubik-hebrew.woff2", weight: "400 900", display: "swap", adjustFontFallback: false, variable: "--rubik-hebrew",
  declarations: [{ prop: "unicode-range", value: "U+0307-0308, U+0590-05FF, U+200C-2010, U+20AA, U+25CC, U+FB1D-FB4F" }],
});
const rubikLatinExt = localFont({
  src: "./rubik-latin-ext.woff2", weight: "400 900", display: "swap", adjustFontFallback: false, preload: false, variable: "--rubik-latin-ext",
  declarations: [{ prop: "unicode-range", value: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20A9, U+20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF" }],
});
const rubikCyrillic = localFont({
  src: "./rubik-cyrillic.woff2", weight: "400 900", display: "swap", adjustFontFallback: false, preload: false, variable: "--rubik-cyrillic",
  declarations: [{ prop: "unicode-range", value: "U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116" }],
});
const rubikCyrillicExt = localFont({
  src: "./rubik-cyrillic-ext.woff2", weight: "400 900", display: "swap", adjustFontFallback: false, preload: false, variable: "--rubik-cyrillic-ext",
  declarations: [{ prop: "unicode-range", value: "U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F" }],
});
const rubikArabic = localFont({
  src: "./rubik-arabic.woff2", weight: "400 900", display: "swap", adjustFontFallback: false, preload: false, variable: "--rubik-arabic",
  declarations: [{ prop: "unicode-range", value: "U+0600-06FF, U+0750-077F, U+0870-0891, U+0897-08E1, U+08E3-08FF, U+200C-200E, U+2010-2011, U+204F, U+2E41, U+FB50-FDFF, U+FE70-FE74, U+FE76-FEFC, U+102E0-102FB, U+10E60-10E7E, U+10EC2-10EFF, U+1EE00-1EEFF" }],
});
const assistantLatin = localFont({
  src: "./assistant-latin.woff2", weight: "300 600", display: "swap", adjustFontFallback: false, variable: "--assistant-latin",
  declarations: [{ prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" }],
});
const assistantHebrew = localFont({
  src: "./assistant-hebrew.woff2", weight: "300 600", display: "swap", adjustFontFallback: false, variable: "--assistant-hebrew",
  declarations: [{ prop: "unicode-range", value: "U+0307-0308, U+0590-05FF, U+200C-2010, U+20AA, U+25CC, U+FB1D-FB4F" }],
});
const assistantLatinExt = localFont({
  src: "./assistant-latin-ext.woff2", weight: "300 600", display: "swap", adjustFontFallback: false, preload: false, variable: "--assistant-latin-ext",
  declarations: [{ prop: "unicode-range", value: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20A9, U+20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF" }],
});

/** Classes for <html>. app/globals.css puts the variables together as --font-rubik and --font-assistant. */
export const fontVariables = [rubikLatin, rubikLatinExt, rubikHebrew, rubikCyrillic, rubikCyrillicExt, rubikArabic, assistantLatin, assistantLatinExt, assistantHebrew].map((f) => f.variable).join(" ");
