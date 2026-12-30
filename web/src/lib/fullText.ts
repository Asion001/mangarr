// Text cut off with three dots shows all of it when the mouse rests on it,
// everywhere in the app, without every place having to say so.

/** isCut says whether an element's text ends in dots because it doesn't fit. */
function isCut(el: HTMLElement) {
  const style = getComputedStyle(el);
  if (style.textOverflow === "ellipsis" && style.overflowX !== "visible" && el.scrollWidth > el.clientWidth) return true;
  return !!style.webkitLineClamp && style.webkitLineClamp !== "none" && el.scrollHeight > el.clientHeight + 1;
}

/** showFullText gives cut text a tooltip as the mouse comes over it, unless it has one of its own. */
export function showFullText(root: Document = document) {
  const over = (e: Event) => {
    let el = e.target instanceof HTMLElement ? e.target : null;
    for (let i = 0; el && i < 5; i++, el = el.parentElement) {
      const ours = el.dataset.fullText !== undefined;
      if (el.title && !ours) return;
      if (isCut(el)) {
        el.title = el.innerText.trim();
        el.dataset.fullText = "";
        return;
      }
      if (ours) {
        el.removeAttribute("title");
        delete el.dataset.fullText;
      }
    }
  };
  root.addEventListener("mouseover", over, { passive: true });
  return () => root.removeEventListener("mouseover", over);
}
