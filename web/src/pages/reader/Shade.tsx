/**
 * Shade dims the reader under a panel, and a tap on it closes the panel. It
 * lies on the reader's own page rather than being fixed to the screen: Safari
 * paints solid bars behind the clock and its address bar when something fixed
 * touches the screen's edges, where the page would otherwise show through.
 */
export function Shade({ onClick }: { onClick: () => void }) {
  return <div className="absolute inset-0 z-20 bg-black/60" onClick={onClick} aria-hidden="true" />;
}
