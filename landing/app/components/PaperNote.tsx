import { num } from "../../lib/ui";

/** Only on paper. A list is drawn while he scrolls, and what is not drawn is not printed. To draw all of it for the
 *  printer would be 59 pages and a file of 190 MB, also for somebody who pressed Ctrl+P by mistake. */
export default function PaperNote({ shown, total }: { shown: number; total: number }) {
  if (shown >= total) return null;
  return (
    <p className="kt-paper">
      מודפסים כאן {num(shown)} מתוך {num(total)} מוצרים. כדי להדפיס את כולם, גללו קודם עד סוף הרשימה.
    </p>
  );
}
