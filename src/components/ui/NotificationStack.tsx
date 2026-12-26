import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const NotificationContainer = createContext<HTMLDivElement | null>(null);

export function NotificationStack({ children }: { children: ReactNode }) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);

  return (
    <NotificationContainer.Provider value={container}>
      <div
        ref={setContainer}
        className="notice-stack"
        aria-label="通知"
        role="region"
      />
      {children}
    </NotificationContainer.Provider>
  );
}

// Each card owns its timer so other tasks' progress events cannot postpone dismissal.
export function NotificationCard({ children, duration, onDismiss, closing = false }: {
  children: ReactNode;
  duration?: number;
  onDismiss?: () => void;
  closing?: boolean;
}) {
  const container = useContext(NotificationContainer);
  const [expired, setExpired] = useState(false);
  const leaving = closing || expired;
  const dismiss = useRef(onDismiss);
  useLayoutEffect(() => { dismiss.current = onDismiss; }, [onDismiss]);

  useLayoutEffect(() => {
    if (container) container.scrollTop = container.scrollHeight;
  }, [container]);

  useEffect(() => {
    if (!duration || leaving) return;
    const timer = window.setTimeout(() => setExpired(true), duration);
    return () => window.clearTimeout(timer);
  }, [duration, leaving]);

  // Fallback for disabled animations and background WebViews.
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => dismiss.current?.(), 200);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  return container ? createPortal(
    <div className="notice-card" data-leaving={leaving} inert={leaving}
      onAnimationEnd={event => {
        if (leaving && event.animationName === "notice-out") onDismiss?.();
      }}>
      {children}
    </div>, container) : null;
}
