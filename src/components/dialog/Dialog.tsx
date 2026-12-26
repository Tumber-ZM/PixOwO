import { createPortal } from "react-dom";
import { TriangleAlert, LoaderCircle, X } from "lucide-react";
import { useId, useRef, type ReactNode } from "react";

import { Button } from "../settings/Controls";
import { Button as CloseButton } from "../shadcn/button";
import { useKeyboardLayer } from "./useKeyboardLayer";

interface DialogProps {
  open: boolean;
  title: string;
  children?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 可选的第三个按钮，例如「不保存」 */
  secondaryLabel?: string;
  onSecondary?: () => void;
  danger?: boolean;
  busy?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function Dialog({
  open,
  title,
  children,
  confirmLabel = "确认",
  cancelLabel = "取消",
  secondaryLabel,
  onSecondary,
  danger = false,
  busy = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
}: DialogProps) {
  const id=useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const dismiss = () => {
    if (!busy) onCancel();
  };
  const contentRef = useRef<HTMLDivElement>(null);
  const initialFocus = useRef({
    get current() {
      return contentRef.current?.querySelector<HTMLElement>('input:not([disabled]),textarea:not([disabled])')
        ?? panelRef.current?.querySelector<HTMLElement>("footer button:not([disabled])") ?? null;
    },
  }).current;
  useKeyboardLayer(panelRef, { open, level: 2, onEscape: dismiss, initialFocus });

  if (!open) return null;

  return createPortal(
    <div className="pref-overlay" onClick={event=>{event.stopPropagation(); if(event.target===event.currentTarget)dismiss()}}>
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={id}
        aria-busy={busy} tabIndex={-1} className="pref-dialog">
        <header>
          {danger&&<TriangleAlert aria-hidden size={20}/>}
          <h2 id={id}>{title}</h2>
          <CloseButton type="button" variant="ghost" size="icon" aria-label="关闭对话框" disabled={busy} onClick={dismiss}><X/></CloseButton>
        </header>
        {children&&<div ref={contentRef} className="pref-dialog-body">{children}</div>}
        <footer>
          <Button onClick={dismiss} disabled={busy}>{cancelLabel}</Button>
          {secondaryLabel&&onSecondary&&<Button onClick={onSecondary} disabled={busy}>{secondaryLabel}</Button>}
          <Button variant={danger?"danger-solid":"primary"} onClick={onConfirm}
            icon={busy?<LoaderCircle className="animate-spin"/>:undefined}
            disabled={busy||confirmDisabled}>{confirmLabel}</Button>
        </footer>
      </div>
    </div>,document.body
  );
}
