import { type RefObject, useEffect, useRef, useState } from "react";

/**
 * What every dialog on the download page does: it stays mounted while it fades out, Escape closes
 * it, the page behind does not scroll, Tab stays inside, and focus returns to what opened it.
 */
export function useDialog({
  open,
  onClose,
  panel,
  initialFocus,
}: {
  open: boolean;
  onClose: () => void;
  panel: RefObject<HTMLElement | null>;
  initialFocus: RefObject<HTMLElement | null>;
}) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (open) {
      setMounted(true);
      const raf = requestAnimationFrame(() =>
        requestAnimationFrame(() => setShown(true)),
      );
      return () => cancelAnimationFrame(raf);
    }
    setShown(false);
    const timer = setTimeout(() => setMounted(false), 180);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!mounted) return;
    const opener = document.activeElement;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
      if (e.key !== "Tab" || !panel.current) return;
      const items = panel.current.querySelectorAll<HTMLElement>(
        "button:not([disabled]), a[href]",
      );
      const first = items[0];
      const last = items[items.length - 1];
      const inside = panel.current.contains(document.activeElement);
      if (e.shiftKey && (!inside || document.activeElement === first)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
        e.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const focus = setTimeout(() => initialFocus.current?.focus(), 30);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
      clearTimeout(focus);
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, [mounted, panel, initialFocus]);

  return { mounted, shown };
}
