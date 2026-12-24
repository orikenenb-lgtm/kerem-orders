// What the fields of a form really show, by their data-k.
//
// React does not always know it. On a slow line people type before the code of the
// page is there, and some password managers put the text into a field without telling
// the page. The next drawing would wipe it, and the button would send an empty field.
// So the forms look at their fields once when they start, and again when they send.

export function shown(form: HTMLFormElement | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const el of form?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-k]") ?? []) out[el.dataset.k!] = el.value;
  return out;
}
