import type { ReactNode } from "react";

export interface FieldProps {
  label: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}

/** 设置行：左侧标签/描述，右侧控件；样式见 global.css 的 `.field`。 */
export function Field({ label, description, children }: FieldProps) {
  return (
    <div className="field">
      <div className="min-w-0">
        <div className="text-body text-text">{label}</div>
        {description && <div className="text-micro text-text-2">{description}</div>}
      </div>
      <div className="flex min-w-0 items-center justify-end">{children}</div>
    </div>
  );
}