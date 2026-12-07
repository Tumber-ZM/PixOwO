import type { ReactNode } from "react";

export function TopbarLayout({ search, children }: { search?: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex h-topbar min-w-0 shrink-0 items-center gap-3 border-b border-line bg-paper px-6">
      {search && <div className="min-w-[min(10rem,45%)] max-w-[320px] flex-1">{search}</div>}
      {children && (
        <div className="scroll-x-hidden flex min-w-0 items-center gap-3 overflow-x-auto [&>*]:shrink-0">
          {children}
        </div>
      )}
    </header>
  );
}
