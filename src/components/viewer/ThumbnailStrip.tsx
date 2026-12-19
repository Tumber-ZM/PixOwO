import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";

const visible = 5;
const step = 3;

interface Props {
  start: number;
  count: number;
  page: number;
  thumbnail?: (page: number) => ReactNode;
  onBrowse: Dispatch<SetStateAction<number>>;
  onSelect: (page: number) => void;
}

export function ThumbnailStrip({ start, page, count, thumbnail, onBrowse, onSelect }: Props) {
  const strip = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; start: number; moved: boolean } | null>(null);
  const max = Math.max(0, count - visible);
  const [loadedStart, setLoadedStart] = useState(start);
  const [dragging, setDragging] = useState(false);
  const range = `${start + 1}–${start + visible} 页`;

  // Keep overlapping images mounted, but skip requests for pages we scroll past.
  useEffect(() => {
    if (loadedStart === start) return;
    const timer = setTimeout(() => setLoadedStart(start), 90);
    return () => clearTimeout(timer);
  }, [start, loadedStart]);

  useLayoutEffect(() => {
    if (!max) return;
    const el = strip.current!;
    let pixels = 0;
    let last = 0;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (event.timeStamp - last > 180 || pixels * delta < 0) pixels = 0;
      last = event.timeStamp;
      pixels += event.deltaMode ? Math.sign(delta) * 100 : delta;
      const pages = Math.trunc(pixels * step / 100);
      if (!pages) return;
      pixels -= pages * 100 / step;
      onBrowse(current => Math.max(0, Math.min(max, current + pages)));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [max, onBrowse]);

  const previous = useRef(start);
  useLayoutEffect(() => {
    const shift = start - previous.current;
    previous.current = start;
    if (!shift || Math.abs(shift) >= visible || dragging || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const row = strip.current!.firstElementChild as HTMLElement;
    const offset = shift * (row.children[1].getBoundingClientRect().left - row.children[0].getBoundingClientRect().left);
    const animation = row.animate([{ transform: `translateX(${offset}px)` }, { transform: "none" }],
      { duration: 130, easing: "ease-out" });
    return () => animation.cancel();
  }, [start, dragging]);

  return (
    <div className="viewer-strip" ref={strip} onDragStart={event => event.preventDefault()}>
      <div className="viewer-strip-row"
        onPointerDown={event => {
          if (!max || event.button !== 0 || !event.isPrimary) return;
          drag.current = { x: event.clientX, start, moved: false };
        }}
        onPointerMove={event => {
          const from = drag.current;
          if (!from || !(event.buttons & 1)) return;
          const dx = from.x - event.clientX;
          if (!from.moved && Math.abs(dx) < 6) return;
          from.moved = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
          onBrowse(Math.max(0, Math.min(max, from.start + Math.round(dx * visible / event.currentTarget.clientWidth))));
        }}
        onLostPointerCapture={() => { drag.current = null; setDragging(false); }}
        onPointerUp={() => { drag.current = null; setDragging(false); }}>
        {Array.from({ length: Math.min(visible, count) }, (_, i) => start + i).map(index => (
          <button key={index} type="button" className="viewer-thumbnail" aria-label={`第 ${index + 1} 页`}
            aria-current={index === page ? "page" : undefined} onClick={() => onSelect(index)}>
            <span aria-hidden="true">{index + 1}</span>
            {index >= loadedStart && index < loadedStart + visible && thumbnail?.(index)}
          </button>
        ))}
      </div>
      {max > 0 && (
        <div className="viewer-strip-track">
          <input type="range" min={0} max={max} value={start} aria-label="浏览缩略图" aria-valuetext={range}
            style={{ "--thumb-width": visible / count * 100 + "%" } as React.CSSProperties}
            onChange={event => onBrowse(event.currentTarget.valueAsNumber)}
            onPointerDown={() => setDragging(true)}
            onPointerUp={event => { setDragging(false); event.currentTarget.blur(); }}
            onPointerCancel={() => setDragging(false)}
            onKeyDown={event => { if (event.key === "Escape") event.currentTarget.blur(); }} />
          <span aria-hidden="true">{range}</span>
        </div>
      )}
    </div>
  );
}
