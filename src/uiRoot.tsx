import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";
import "./styles/global.css";
import "./styles/ui-one.css";
import "./styles/ui-two.css";
import "./styles/ui-three.css";
import "./styles/ui-four.css";
import "./styles/ui-four-b.css";
import "./styles/ui-five.css";
import "./styles/ui-five-b.css";
import "./styles/ui-five-c.css";
import "./styles/ui-six.css";
import "./styles/ui-six-b.css";
import { TooltipProvider } from "./components/shadcn/tooltip";

/** Keep isolated component tests on the same theme and providers as the desktop window. */
export function createUiRoot(container: Element) {
  const root = createRoot(container);
  return {
    render(children: ReactNode) {
      root.render(<TooltipProvider>{children}</TooltipProvider>);
    },
    unmount() { root.unmount(); },
  };
}
