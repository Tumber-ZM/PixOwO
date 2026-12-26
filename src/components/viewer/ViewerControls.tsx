import type { ButtonProps } from "../ui/Button";
import type { IconButtonProps } from "../ui/IconButton";
import { Button as BaseButton } from "../shadcn/button";

export function Button({type="button",variant="outline",icon,children,className="",...props}:ButtonProps){
  return <BaseButton {...props} type={type} data-tone={variant}
    variant={variant==="primary"?"default":"outline"} className={"reader-action "+className}>
    {icon}{children}
  </BaseButton>
}

export function IconButton({label,active,danger,type="button",className="",...props}:IconButtonProps){
  return <BaseButton type={type} variant="ghost" size="icon"
    className={"reader-icon "+className} data-active={active} data-danger={danger}
    title={label} aria-label={label} aria-pressed={active} {...props}/>
}
