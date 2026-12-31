import { useEffect, useLayoutEffect, useRef } from "react";
import { useNavigationType } from "react-router";
import { scrollBox } from "./scroll";
import { sessionState } from "./urlState";

/** scrollerOf is what scrolls the titles inside el: the table's own box, a box around the page, or in a phone's browser tab the page itself. */
export const scrollerOf = (el: HTMLElement) => el.querySelector("[data-scroller]") ?? scrollBox(el) ?? document.scrollingElement!;

/** useKeptPlace puts the page, or the table inside it, back where it was when someone returns with Back. key names the page in this tab's storage. */
export function useKeptPlace(key: string, ready: boolean, table = false) {
  const back = useNavigationType() === "POP";
  const box = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    if (!ready || done.current || !box.current) return;
    done.current = true;
    const place = back ? sessionState.get(key, 0) : 0;
    if (place > 0) scrollerOf(box.current).scrollTop = place;
  }, [key, back, ready]);
  useEffect(() => {
    if (!ready || !box.current) return;
    const scroller = scrollerOf(box.current);
    // the page's own scrolling is told to the document
    const says = scroller === document.scrollingElement ? document : scroller;
    let at = scroller.scrollTop;
    const moved = () => { at = scroller.scrollTop; };
    says.addEventListener("scroll", moved, { passive: true });
    return () => {
      says.removeEventListener("scroll", moved);
      sessionState.set(key, at);
    };
  }, [key, table, ready]);
  return box;
}
