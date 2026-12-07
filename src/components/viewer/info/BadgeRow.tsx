import { Layers } from "lucide-react";

import { Badge } from "../../ui";

export interface BadgeRowProps {
  r18?: boolean;
  ai?: boolean;
  gif?: boolean;
  local?: boolean;
  deleted?: boolean;
  pages?: number;
  className?: string;
}

/** 徽章行：本地/在线共用，顺序固定 */
export function BadgeRow({ r18, ai, gif, local, deleted, pages, className = "gap-1.5" }: BadgeRowProps) {
  const showPage = (pages ?? 0) > 1;
  if (!r18 && !ai && !gif && !local && !deleted && !showPage) return null;
  return (
    <div className={`flex flex-wrap ${className}`}>
      {local && <Badge tone="local">本地</Badge>}
      {r18 && <Badge tone="r18">R18</Badge>}
      {ai && <Badge tone="ai">AI</Badge>}
      {gif && <Badge tone="gif">GIF</Badge>}
      {deleted && <Badge tone="deleted">已删除</Badge>}
      {showPage && (
        <Badge tone="page">
          <Layers size={8} />
          {pages}
        </Badge>
      )}
    </div>
  );
}
