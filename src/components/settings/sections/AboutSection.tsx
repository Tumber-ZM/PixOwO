import type { AppInfo } from "../../../types/ipc";
import { Field, SectionCard } from "../../ui";

export interface AboutSectionProps {
  about: AppInfo | null;
  checking: boolean;
  updateMessage: string | null;
  onCheckNow: () => void;
  onOpenRepo: () => void;
}

/** 关于：版本、数据目录、许可证与更新入口。 */
export function AboutSection({
  about,
  checking,
  updateMessage,
  onCheckNow,
  onOpenRepo,
}: AboutSectionProps) {
  const repoUrl = about?.repo_url ?? "https://github.com/Tumber-ZM/PixOwO";

  return (
    <SectionCard title="关于">
      <Field label="版本">
        <span className="text-label text-text-2">{about ? `v${about.version}` : "…"}</span>
      </Field>
      <Field label="数据目录">
        <span className="break-all text-right text-label text-text-2">
          {about?.data_dir ?? "…"}
        </span>
      </Field>
      <Field label="许可证">
        <span className="text-label text-text-2">GPL-3.0</span>
      </Field>
      <Field label="检查更新" description="启动时检查更新已移到「通用」">
        <div className="flex flex-wrap items-center justify-end gap-3">
          <button type="button" className="btn" disabled={checking} onClick={onCheckNow}>
            {checking ? "检查中…" : "检查更新"}
          </button>
          {updateMessage && <span className="text-micro text-text-2">{updateMessage}</span>}
        </div>
      </Field>
      <Field label="项目链接">
        <div className="flex items-center gap-3">
          <span className="max-w-[240px] truncate text-micro text-text-3" title={repoUrl}>
            {repoUrl}
          </span>
          <button type="button" className="btn shrink-0" onClick={onOpenRepo}>
            打开仓库
          </button>
        </div>
      </Field>
    </SectionCard>
  );
}