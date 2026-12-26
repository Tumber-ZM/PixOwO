import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { useKeyboardLayer } from "../dialog/useKeyboardLayer";

export interface MenuItem {
  label: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
  /** 该项之前画一条分隔线 */
  separatorBefore?: boolean;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
}

const EDGE = 8;

/**
 * 右键菜单。挂在 body 上，避免被容器的 overflow 裁掉；
 * 贴边时向内收，保证整块可见。浮层用 `.pop-shadow` 与底色分层。
 */
export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  useKeyboardLayer(ref, {
    level: 3, onEscape: onClose,
    onKeyDown(event) {
      if (!ref.current || !["ArrowDown","ArrowUp","Home","End"].includes(event.key)) return;
      const rows = Array.from(ref.current.querySelectorAll<HTMLButtonElement>("button:enabled"));
      if (!rows.length) return;
      event.preventDefault();
      const i = rows.findIndex(row => row === document.activeElement);
      const last = rows.length - 1;
      const next = event.key === "Home" ? 0 : event.key === "End" ? last
        : event.key === "ArrowDown" ? (i + 1) % rows.length : i <= 0 ? last : i - 1;
      rows[next].focus();
    },
  });

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const reposition = () => {
      const { width, height } = menu.getBoundingClientRect();
      menu.style.left = Math.max(EDGE, Math.min(x, innerWidth - width - EDGE)) + "px";
      menu.style.top = Math.max(EDGE, Math.min(y, innerHeight - height - EDGE)) + "px";
    };
    reposition();
    const observer = new ResizeObserver(reposition);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [x, y]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node)) return;
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      tabIndex={-1}
      className="ctx-menu pop-shadow"
      role="menu"
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item, index) => (
        <div key={`${item.label}-${index}`}>
          {item.separatorBefore && <div className="ctx-sep" />}
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            data-danger={item.danger}
            disabled={item.disabled}
            onClick={() => {
              item.onSelect();
              onClose();
            }}
          >
            {item.shortcut && <span aria-hidden="true" className="float-right text-text-3">{item.shortcut}</span>}
            {item.label}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
