import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { useKeyboardLayer } from "../dialog/useKeyboardLayer";

interface Props {
  page: number;
  count: number;
  thumbnail?: (page: number) => ReactNode;
  onChange: (page: number) => void;
}

const rowHeight = 158;

function PageSheet({ page, count, thumbnail, onChange, onClose }: Props & { onClose: () => void }) {
  const sheet = useRef<HTMLDivElement>(null);
  useKeyboardLayer(sheet, { initialFocus: sheet, onEscape: onClose });
  const [range, setRange] = useState({ columns: 1, start: 0, end: 0 });

  useLayoutEffect(() => {
    const el = sheet.current!;
    const update = (center: boolean) => {
      const columns = Math.max(1, Math.floor(el.clientWidth / 128));
      const height = Math.ceil(count / columns) * rowHeight;
      el.style.setProperty("--sheet-height", height + "px");
      if (center) el.scrollTop = (Math.floor(page / columns) + 0.5) * rowHeight - el.clientHeight / 2;
      const start = Math.max(0, Math.floor(el.scrollTop / rowHeight) - 1) * columns;
      const end = Math.min(count, (Math.ceil((el.scrollTop + el.clientHeight) / rowHeight) + 1) * columns);
      setRange(old => old.columns === columns && old.start === start && old.end === end ? old : { columns, start, end });
    };
    const scroll = () => update(false);
    const observer = new ResizeObserver(() => update(true));
    observer.observe(el);
    el.addEventListener("scroll", scroll);
    update(true);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", scroll);
    };
  }, [page, count]);

  const { columns, start, end } = range;
  return (
    <div className="viewer-sheet" ref={sheet} role="region" aria-label="页面缩略图" tabIndex={0}>
      <div style={{ height: "var(--sheet-height)", paddingTop: start / columns * rowHeight,
        display: "grid", gridTemplateColumns: "repeat(" + columns + ", 1fr)", gridAutoRows: rowHeight }}>
        {Array.from({ length: end - start }, (_, i) => start + i).map(index => (
          <button key={index} type="button" className="viewer-thumbnail" aria-label={"第 " + (index + 1) + " 页"}
            aria-current={index === page ? "page" : undefined} onClick={() => onChange(index)}>
            <span aria-hidden="true">{index + 1}</span>
            {thumbnail?.(index)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function PageNavigation(props: Props) {
  const { page, count, thumbnail, onChange } = props;
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [preview, setPreview] = useState<number | null>(null);

  useEffect(() => {
    if (hover === null) {
      setPreview(null);
      return;
    }
    const timer = setTimeout(() => setPreview(hover), 80);
    return () => clearTimeout(timer);
  }, [hover]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: MouseEvent) => {
      if (event.target instanceof Element && !event.target.closest("button, a, input, textarea, select, [role=button]")) {
        setOpen(false);
      }
    };
    document.addEventListener("click", dismiss, true);
    return () => document.removeEventListener("click", dismiss, true);
  }, [open]);

  return (
    <>
      <div className="viewer-rail">
        <input type="range" aria-label="翻页进度" aria-orientation="vertical" min={1} max={count}
          value={page + 1} onChange={event => onChange(event.currentTarget.valueAsNumber - 1)}
          onPointerMove={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            const ratio = (event.clientY - rect.top - 8) / Math.max(1, rect.height - 16);
            setHover(Math.round(Math.max(0, Math.min(1, ratio)) * (count - 1)));
          }}
          onLostPointerCapture={() => setHover(null)}
          onPointerLeave={() => setHover(null)} onPointerCancel={() => setHover(null)} />
        {hover !== null && (
          <div className="viewer-rail-preview" aria-hidden="true" style={{ top: hover / (count - 1) * 100 + "%" }}>
            {preview === hover && <div key={hover}>{thumbnail?.(hover)}</div>}
            第 {hover + 1} 页
          </div>
        )}
      </div>
      <button type="button" className="viewer-sheet-toggle" aria-expanded={open}
        hidden={open} onClick={() => setOpen(true)}>页面缩略图</button>
      {open && <PageSheet {...props} onClose={() => setOpen(false)} onChange={index => {
        onChange(index);
        setOpen(false);
      }} />}
    </>
  );
}
