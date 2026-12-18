/** scrollToTop brings el to the top of the box that scrolls it, and only that
 *  box. scrollIntoView also scrolls every ancestor that can move, overflow
 *  hidden or not, and in an iOS home screen app that slid the whole layout up
 *  under the status bar. margin leaves that much room above el. */
export function scrollToTop(el: HTMLElement, margin = 0) {
  for (let box = el.parentElement; box; box = box.parentElement) {
    if (box.scrollHeight <= box.clientHeight || !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
    box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - margin;
    return;
  }
  // nothing inside scrolls: the page itself does (a phone's browser tab)
  const page = document.scrollingElement;
  if (page) page.scrollTop += el.getBoundingClientRect().top - margin;
}

/** scrollBox is the box that scrolls el, or null when the page itself does
 *  (a phone's browser tab), as IntersectionObserver wants for its root. A
 *  box that doesn't scroll holds everything inside it, so as a root it would
 *  say all of it is on screen. */
export function scrollBox(el: HTMLElement): HTMLElement | null {
  for (let box = el.parentElement; box; box = box.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
  }
  return null;
}

/** edgeRow is a sideways row of cards that scrolls out to the edges of the
 *  page instead of stopping at its padding: the row reaches into the page's
 *  padding (p-4, md:p-6) and its first card, and a spacer after its last,
 *  keep the cards lined up with the rest of the page at rest. */
export const edgeRow = "-mx-4 flex overflow-x-auto scroll-px-4 md:-mx-6 md:scroll-px-6 [&>:first-child]:ml-4 md:[&>:first-child]:ml-6 after:w-px after:shrink-0 after:content-[''] md:after:w-2";
