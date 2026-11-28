import type { ReactNode } from "react";

export interface SectionCardProps {
  title: string;
  description?: string;
  children: ReactNode;
}

/** 设置分区卡片：1px 线 + 圆角 + 白底。 */
export function SectionCard({ title, description, children }: SectionCardProps) {
  return (
    <section className="border border-line rounded-card bg-surface p-5">
      <h3 className="text-label text-text">{title}</h3>
      {description && <p className="text-micro text-2 mb-2">{description}</p>}
      {children}
    </section>
  );
}