import { Info } from "lucide-react";
import { Hint } from "../shadcn/tooltip";
import type { ReactNode } from "react";
import { Check, ChevronDown, Laptop, Moon, Sun } from "lucide-react";
import type { IconButtonProps } from "../ui/IconButton";
import { Button as Base } from "../shadcn/button";
import { Switch as BaseSwitch } from "../shadcn/switch";
import { Input } from "../shadcn/input";
import { ToggleGroup, ToggleGroupItem } from "../shadcn/toggle-group";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../shadcn/dropdown-menu";

interface FieldProps {
  label: ReactNode;
  /** 选项说明：统一以 label 右侧 info 图标的 tooltip 展示，不再常驻占行 */
  description?: string;
  children: ReactNode;
}

interface NumberFieldProps {
  value: string;
  onChange: (value: string) => void;
  unit?: string;
  min?: number;
  step?: number;
  ariaLabel: string;
}

interface SectionCardProps {
  title: string;
  /** 分区说明：收进标题右侧 info 图标的 tooltip */
  description?: string;
  children: ReactNode;
}

interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
}

interface SwitchProps {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  disabled?: boolean;
}

interface SegmentedOption {
  value: string;
  label: string;
}

interface SegmentedControlProps {
  value: string;
  options: SegmentedOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
}

export { Button } from "../ui/Button";

export function IconButton({label,active,danger,...props}:IconButtonProps) {
  return <Base type="button" size="icon" variant="ghost" aria-pressed={active} data-tone={danger?"danger":undefined}
    title={label} aria-label={label} {...props}/>
}

export function Switch({label,checked,onChange,disabled}:SwitchProps){
  return <BaseSwitch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onChange}/>
}

function HelpLabel({label, description}:{label:ReactNode; description?:string}) {
  if (!description) return <>{label}</>
  return <Hint text={description} side="bottom">
    <button type="button" className="pref-help" aria-label={typeof label === "string" ? label + "说明" : undefined}>
      {label}<Info aria-hidden size={14}/>
    </button>
  </Hint>
}

export function SectionCard({title,description,children}:SectionCardProps){
  return <section className="settings-section">
    <header><h3><HelpLabel label={title} description={description}/></h3></header>
    {children}
  </section>
}

export function Field({label,description,children}:FieldProps){
  return <div className="field pref-field">
    <div className="pref-label"><HelpLabel label={label} description={description}/></div>
    <div className="pref-value">{children}</div>
  </div>
}

export function SegmentedControl({ariaLabel,value,onChange,options}:SegmentedControlProps) {
  const icons:Record<string,ReactNode>={light:<Sun/>,dark:<Moon/>,system:<Laptop/>}
  return <ToggleGroup type="single" aria-label={ariaLabel} className="px-segments" value={value}
    onValueChange={v=>{if(v)onChange(v)}}>
    {options.map(o=><ToggleGroupItem key={o.value} value={o.value}>{icons[o.value]}{o.label}</ToggleGroupItem>)}
  </ToggleGroup>
}

export function Select({value,options,ariaLabel,onChange,disabled}:SelectProps & {disabled?: boolean}) {
  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger asChild><Base variant="outline" type="button" aria-label={ariaLabel} disabled={disabled} className="pref-select">
      <span className="truncate">{options.find(o=>o.value===value)?.label}</span><ChevronDown/>
    </Base></DropdownMenuTrigger>
    <DropdownMenuContent align="end" collisionPadding={8} className="pref-options">
      {options.map(o=><DropdownMenuItem key={o.value} onSelect={()=>onChange(o.value)}>
        {value===o.value?<Check/>:<span className="w-4"/>}{o.label}
      </DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>
}

export function NumberField({value,onChange,ariaLabel,unit,min,step}:NumberFieldProps){
  return <div className="pref-number">
    <Input type="number" aria-label={ariaLabel} min={min} step={step} value={value}
      onChange={e=>onChange(e.currentTarget.value)}/>
    {unit&&<span>{unit}</span>}
  </div>
}
