// Where the small number pad stands (lib/pad.ts).
import { padPlace } from "../lib/pad.ts";
let n = 0;
const eq = (name, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) { console.error(`✗ ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); process.exit(1); } n++; console.log(`✓ ${name}`); };
const pad = { w: 178, h: 290 }, box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });
eq("phone, product on the right: the pad on the left of it", padPlace(box(210, 500, 160, 44), box(205, 200, 175, 400), pad, 393, 780), { x: 21, y: 377 });
eq("phone, product on the left: on the right of it", padPlace(box(20, 500, 160, 44), box(12, 200, 175, 400), pad, 393, 780), { x: 193, y: 377 });
eq("the field stands low: the pad ends above the bar", padPlace(box(20, 740, 160, 44), box(12, 400, 175, 400), pad, 393, 780), { x: 193, y: 484 });
eq("the field stands high: the pad begins on the screen", padPlace(box(20, 20, 160, 44), box(12, -300, 175, 400), pad, 393, 780), { x: 193, y: 6 });
eq("a narrow product on a tablet: on the side with more room", padPlace(box(600, 500, 120, 44), box(580, 200, 180, 400), pad, 800, 1200), { x: 396, y: 377 });
eq("a line of the cart: beside the field", padPlace(box(20, 500, 130, 44), null, pad, 393, 780), { x: 156, y: 377 });
eq("the row with add of an open product: above all of it", padPlace(box(200, 700, 150, 48), box(0, 690, 393, 90), pad, 393, 780), { x: 6, y: 394 });
eq("no room at either side: above the field", padPlace(box(130, 600, 130, 44), null, pad, 393, 780), { x: 209, y: 304 });
eq("and none above it: under it", padPlace(box(130, 100, 130, 44), null, pad, 393, 780), { x: 209, y: 150 });
console.log(`\n${n} pad tests passed`);
