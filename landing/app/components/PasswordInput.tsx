"use client";

import { useState } from "react";
import s from "./PasswordInput.module.css";

// Password input with a show/hide toggle, shared by login / register / reset.
//
// The toggle is a real button (not an icon-div): keyboard reachable, named in
// Hebrew, aria-pressed reflects the state. type="button" so pressing it never
// submits the surrounding form. The input keeps whatever autocomplete the
// caller passes ("current-password" / "new-password") — browsers key their
// password managers off that attribute.
export default function PasswordInput({
  style,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false);
  return (
    <span className={s.wrap}>
      <input
        {...props}
        type={show ? "text" : "password"}
        // Its own letters say in which direction it reads, not the page: the page
        // showed "Toys-2026!" as "!Toys-2026", and he believed that he mistyped it.
        dir="auto"
        // While it is shown it is an ordinary text field: the phone must not make the
        // first letter a capital, correct it, or send it away to be spell-checked.
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        style={{
          ...style,
          width: "100%",
          boxSizing: "border-box",
          // Left and right, whatever the direction of the letters: the button is on the left.
          textAlign: "right",
          paddingLeft: "3.8rem",
        }}
      />
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-pressed={show}
        aria-label={show ? "הסתרת הסיסמה" : "הצגת הסיסמה"}
        title={show ? "הסתרת הסיסמה" : "הצגת הסיסמה"}
        className={s.toggle}
      >
        {show ? "הסתרה" : "הצגה"}
      </button>
    </span>
  );
}
