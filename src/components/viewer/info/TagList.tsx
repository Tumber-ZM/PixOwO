import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Badge } from "../../shadcn/badge";
import { Button } from "../../shadcn/button";

export interface TagItem {
  key: string;
  label: string;
  title?: string;
  value?: string;
}

const PREVIEW_COUNT = 6;

/** 只折叠完整的标签，长译名允许换行，由检视栏统一滚动。 */
export function TagList({ tags, onTag }: { tags: TagItem[]; onTag?: (value: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  if (!tags.length) return null;
  return (
    <div className="reader-tags">
      <div className="flex flex-wrap gap-1.5">
        {(expanded ? tags : tags.slice(0, PREVIEW_COUNT)).map(tag => (
          <Badge key={tag.key} variant="secondary" asChild>
            <button type="button" className="viewer-chip" title={tag.title}
              onClick={() => onTag?.(tag.value ?? tag.label)}>{tag.label}</button>
          </Badge>
        ))}
      </div>
      {tags.length > PREVIEW_COUNT && (
        <Button type="button" variant="ghost" aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronUp /> : <ChevronDown />}
          {expanded ? "收起标签" : "展开全部 " + tags.length + " 个标签"}
        </Button>
      )}
    </div>
  );
}
