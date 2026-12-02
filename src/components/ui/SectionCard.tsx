import { Info } from "lucide-react";
import type { ReactNode } from "react";

import { Tooltip } from "../common/Tooltip";

export interface SectionCardProps {
  title: string;
  /** 分区说明：收进标题右侧 info 图标的 tooltip */
  description?: string;
  children: ReactNode;
}

/** 设置分区卡片：1px 线 + 圆角 + 白底。 */
export function SectionCard({ title, description, children }: SectionCardProps) {
  return (
    <section className="border border-line rounded-card bg-surface p-5">
      <h3 className="text-label text-text">
        {description ? (
          <Tooltip text={description} underline={false}>
            <span className="inline-flex items-center gap-1">
              {title}
              <Info size={12} className="shrink-0 text-text-3" aria-hidden />
            </span>
          </Tooltip>
        ) : (
          title
        )}
      </h3>
      {children}
    </section>
  );
}