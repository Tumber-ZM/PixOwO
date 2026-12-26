import { Button as Base } from "../shadcn/button";
import type { ButtonHTMLAttributes, ReactNode } from "react";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 默认使用描边按钮 */
  variant?: "outline" | "primary" | "danger" | "danger-solid";
  /** 有值时渲染在文字前 */
  icon?: ReactNode;
}

export function Button({variant="outline", icon, children, className="",type="button",...rest}:ButtonProps) {
  return <Base {...rest} type={type} data-tone={variant} className={"pref-btn "+className}
    variant={variant==="primary"?"default":variant==="danger-solid"?"destructive":"outline"}>
    {icon}{children}
  </Base>
}
