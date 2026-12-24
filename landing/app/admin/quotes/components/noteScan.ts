import { useRef, type KeyboardEvent } from "react";
import { isBrokenScan } from "../../../../lib/inventory";
import { useQtyBurstGuard } from "../../inventory/components/WedgeInput";

type Field = HTMLInputElement | HTMLTextAreaElement;

/**
 * onKeyDown for a text field. A scanner types into whatever has the cursor: a barcode that lands in a note is taken
 * out of it again and used as a scan. Otherwise the customer reads the number on his quote, and the product is missing.
 *
 * Only what looks like a code is taken (isBrokenScan: six code characters, four digits among them). A person's words
 * stay, however fast he types, and his Enter begins a new line.
 */
export function useNoteScan({ getValue, setValue, onScan }: { getValue: () => string; setValue: (v: string) => void; onScan: (code: string) => void }) {
  const taken = useRef(false);
  const guard = useQtyBurstGuard({
    getValue,
    setValue: () => undefined, // below, once it is known to be a code
    onBurst: (code, rest) => { if (!isBrokenScan(code)) return; taken.current = true; setValue(rest); onScan(code); },
    onEnter: () => undefined,
  });
  return (e: KeyboardEvent<Field>) => {
    taken.current = false;
    guard({ key: e.key, repeat: e.repeat, timeStamp: e.timeStamp, preventDefault: () => undefined } as KeyboardEvent<HTMLInputElement>);
    if (taken.current) e.preventDefault();
  };
}
