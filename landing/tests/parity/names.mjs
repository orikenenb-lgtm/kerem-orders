// 689 made-up product names in the style of the real ones, and hundreds of
// searches for them: whole words, pieces, codes, typing mistakes. Always the
// same ones: golden.json holds what a real Postgres answered.
let seed = 7;
const r = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pick = (a) => a[Math.floor(r() * a.length)];
const A = "פרוזן בדיספלאי|קלפים זהב|רובוט מכונית|מכונית שלט|אוזניות חוט תפוח|סביבון לחצן|לגו לוחמים|עגלת שכיבה|כדור גומי|ווקי טוקי|סליים לוחמים|מסוק מכבי אש|בובת ברבי|פאזל|שיקשוק|מפריח בלונים|קופת חיסכון|סקוושי|צמיד אפרוח|חניון משאית|סט ציפורניים|שעון|מחק|המבורגר נידו|אננס נידו|ענבים קרח|עגבניה קרח|ביצה קרח|חיילים בשקית|מגנטים|טרקטור|אקדח מים|יויו|חוברת צביעה|מדבקות|באלנס|קורקינט|טלפון|פסנתר|תוף|גיטרה|מטוס|רכבת|מזוודה|כלי מטבח|כלי עבודה|ערכת רופא|דינוזאור|אוהל|בועות סבון|ג׳ירפה|צ'ופר".split("|");
const B = "פוקימון|סטיצ|סטיץ'|מיקי|מיני|קיטי|מריו|ספיידרמן|צהוב|ורודה|כחול|אדום|חום קרם|איכותי|חדש|גדול|ענק|קטן|בקופסה|בשקית גדולה|אורות וצלילים|אורות ומוזיקה|דלתות נפתחות|מדבר|מדברת|אייפון|מרוצים|חד קרן|פיל|דובי|כלב|פירות|LED|USB|2.4G|3D|A5|XL".split("|");
const C = "1/12 ק 288|1/15|1/12 קרטון 300|72 יח|200 יח|144 יח|48 יח|1/4 קרטון 72 יח|24 יח|102 יח|קרטון 864|ק 216|1/12 ק 240 יח|900 יח||||".split("|");
const names = Array.from({ length: 689 }, () => [pick(A), pick(B), r() < 0.4 ? pick(B) : "", pick(C)].filter(Boolean).join(" ").replace(/\s+/g, " "));
// Names that try to break the port: marks and points, two scripts in one word,
// digits next to letters, doubled spaces, LIKE's own signs, strange capitals.
["כּוֹבַע שמש", "ג׳ירפה 2\"", "צ'ופר ג'מבו", "בובת LED-ים", "3D פאזל 1000חלקים", "USBכבל", "מכונית  שלט   רחוק", "50% הנחה", "כדור\\סל", "a_b", "Spider-Man", "SPIDERMAN", "ספיידרמן spider man 1/24",
  "İstanbul", "straße", "½ ליטר", "x²", "\u200fימין", "כדור", "כדור", "כדור", "א", "אב", "Ⅻ", "é", "e\u0301", "١٢٣", "כדורים צבעוניים 1/12", "בובה כלב ומצלמה מיוחדת  24 יח", "סליים בוב ספוג 1/72 קרטון 864",
  "סיכות לכדורים"].forEach((n, i) => { names[i] = n; });
// A dozen real names repeat too: only the id tells those products apart.
for (let i = 0; i < 15; i++) names[40 + i] = names[200 + i * 3];
export const PRODUCTS = names.map((name, i) => ({
  id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, name, sku: "69" + String(Math.floor(r() * 1e11)).padStart(11, "0"), barcode: i % 3 ? "" : "729" + String(1e9 + i * 7919).slice(0, 10),
  price: Math.round((1 + r() * r() * 150) * 100) / 100, category: `קטגוריה ${(i % 20) + 1}`, group_id: 100 + (((i % 20) * 7) % 20),
}));

const LETTERS = [..."אבגדהוזחטיכלמנסעפצקרשת"];
/** One letter missing, one too many, or one wrong. */
const typo = (w) => {
  const c = [...w], k = Math.floor(r() * c.length), what = r();
  if (what < 0.33) c.splice(k, 1); else if (what < 0.66) c.splice(k, 0, pick(LETTERS)); else c[k] = pick(LETTERS);
  return c.join("");
};
/** Searches for any list of products: pieces of the names, typing mistakes, codes. */
export const queriesFor = (rows, n) => {
  const words = rows.flatMap((p) => p.name.split(/\s+/)).filter((w) => w.length > 1);
  const make = [
    () => pick(words), () => typo(pick(words)), () => `${typo(pick(words))} ${pick(words)}`, () => pick(rows).name.split(/\s+/).slice(0, 2).join(" "),
    () => { const t = pick(rows).name, s = Math.floor(r() * Math.max(1, t.length - 3)); return t.slice(s, s + 2 + Math.floor(r() * 12)).trim(); },
    () => (pick(rows).sku ?? "").slice(0, 2 + Math.floor(r() * 9)),
  ];
  const out = new Set();
  for (let i = 0; out.size < n && i < n * 20; i++) out.add(make[i % make.length]());
  return [...out].filter((q) => q.length > 1);
};
export const QUERIES = [...new Set([
  ..."ברבי|בובה|בובת|אננס|פאזל|פזל|ברבייי|רובט|אנס|לגוו|קקקקק|xyzzy|איירפודס|כדור גומי|1/12|72|69|729|led|LED|2.4g|סטיץ|סטיצ'|ג'ירפה|צ׳ופר|כדור סל|א ב|3d a5|״|''|- -|ק 288|קרטון|½|²|é|ß|İ|אורות  וצלילים".split("|"),
  ...Array.from({ length: 260 }, () => typo(pick(A).split(" ")[0])),
  ...Array.from({ length: 160 }, () => `${typo(pick(A))} ${pick(B)}`),
  ...Array.from({ length: 120 }, () => pick(PRODUCTS).sku.slice(0, 2 + Math.floor(r() * 9))),
  ...Array.from({ length: 160 }, () => { const n = pick(names), s = Math.floor(r() * (n.length - 3)); return n.slice(s, s + 2 + Math.floor(r() * 12)).trim(); }),
  ...names.slice(0, 31), "spiderman", "סליים", "6820262603689", "כדור\\", "\\", "\\\\", "כדו\\ר", "50%", "a_b", "😀", "כּוֹבַע", "STRASSE", "istanbul", "i̇stanbul", "٢", "כדור (סל)", "29100", "ב", "7", "L",
])];
