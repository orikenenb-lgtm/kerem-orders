// What the person sees and what the page knows, kept the same: small helpers of the entry forms.

/**
 * What the fields of a form really show, by their data-k.
 *
 * React does not always know it. On a slow line people type before the code of the
 * page is there, and some password managers put the text into a field without telling
 * the page. With `value` the next drawing wiped it, and the button sent an empty field.
 * So the text is left to the browser: no field here has a `value` (`defaultValue` only
 * shows in a field nobody has touched), and every form looks at its fields when it sends.
 */
export function shown(form: HTMLFormElement | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const el of form?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-k]") ?? []) out[el.dataset.k!] = el.value;
  return out;
}

/** As the ref of a refusal: it appears above the button he pressed, and on a small phone
 *  its last line, our phone number, was below the screen. Moves only if it has to.
 *  With key={error}: another refusal in the same place can be longer, and React keeps the element. */
export function toSight(refusal: HTMLElement | null): void {
  refusal?.scrollIntoView({ block: "nearest" });
}

/** Something new stands under the title: up to it, when it is out of sight above. The
 *  bar at the top is measured: its height is not in the CSS yet when a press from
 *  before the code of the page is answered (AutoUpdate.tsx). */
export function toTitle(): void {
  const title = document.querySelector("main h1"), bar = document.querySelector("header");
  if (!title) return;
  const hidden = title.getBoundingClientRect().top - Math.max(bar?.getBoundingClientRect().bottom ?? 0, 0) - 12;
  if (hidden < 0) window.scrollBy(0, hidden);
}

/**
 * An answer has taken the place of the form: the focus goes to it. The browser alone
 * does not move when the answer is higher than a small phone, or when it is shorter
 * than the form was: it stood behind the bar at the top.
 */
export function showAnswer(panel: HTMLElement | null): void {
  if (!panel) return; // as a ref: it is gone again
  panel.focus();
  toTitle();
}
