import type { ReactNode } from "react";
import { Search, X } from "lucide-react";

import { Button } from "../shadcn/button";
import { Badge } from "../shadcn/badge";
import { Input } from "../shadcn/input";

interface TopbarLayoutProps {
  title: string;
  count?: string;
  back?: ReactNode;
  search?: ReactNode;
  children?: ReactNode;
}

export function TopbarLayout({ title, count, back, search, children }: TopbarLayoutProps) {
  return (
    <header className="page-topbar">
      <div className="page-topbar-heading">
        {back}
        <h1 className="truncate-1" title={title}>{title}</h1>
        {count && <Badge variant="secondary" className="px-count">{count}</Badge>}
      </div>
      {(search || children) && (
        <div className="page-topbar-tools">
          {search}
          {children}
        </div>
      )}
    </header>
  );
}

export function ToolbarSearch({ value, onChange, placeholder, label = placeholder, onClear }: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label?: string;
  onClear?: () => void;
}) {
  return (
    <div className="toolbar-search">
      <Search size={16} aria-hidden="true" />
      <Input
        type="search"
        className="box-input px-query"
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        aria-label={label}
        placeholder={placeholder}
      />
      {value && onClear && (
        <Button variant="ghost" type="button" size="icon" className="toolbar-search-clear" aria-label="清除搜索" onClick={onClear}>
          <X size={14} aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
