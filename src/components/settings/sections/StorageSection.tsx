import type { DataSizes } from "../../../types/ipc";
import { Field, SectionCard } from "../../ui";
import { Tooltip } from "../../common/Tooltip";

function formatSize(bytes: number | undefined): string {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export interface StorageSectionProps {
  sizes: DataSizes | null;
  cacheBytes: number | null;
  cacheBusy: boolean;
  onClearCache: () => void;

  migrating: boolean;
  migrationNotice: string | null;
  migrationError: string | null;
  onExportBundle: () => void;
  onChooseBundle: () => void;
  onPickLegacySource: () => void;
  onRelink: () => void;
}

/** 存储与备份：占用、缓存与数据包迁移。 */
export function StorageSection({
  sizes,
  cacheBytes,
  cacheBusy,
  onClearCache,
  migrating,
  migrationNotice,
  migrationError,
  onExportBundle,
  onChooseBundle,
  onPickLegacySource,
  onRelink,
}: StorageSectionProps) {
  return (
    <div className="flex flex-col gap-5">
      <SectionCard title="存储占用">
        <Field label="数据库">
          <span className="text-label text-text-2">{formatSize(sizes?.db)}</span>
        </Field>
        <Field label="缩略图">
          <span className="text-label text-text-2">{formatSize(sizes?.thumbnails)}</span>
        </Field>
        <Field label="元数据">
          <span className="text-label text-text-2">{formatSize(sizes?.metadata)}</span>
        </Field>
        <Field
          label="在线图片缓存"
          description="清空后已看过的图片需要重新下载；缓存上限 512 MB，超了会自动清理最旧的。"
        >
          <div className="flex items-center gap-3">
            <span className="text-label text-text-2">
              已缓存 {cacheBytes === null ? "…" : formatSize(cacheBytes)}
            </span>
            <button
              type="button"
              className="btn"
              disabled={cacheBusy}
              onClick={onClearCache}
            >
              {cacheBusy ? "清理中…" : "清空缓存"}
            </button>
          </div>
        </Field>
      </SectionCard>

      <SectionCard title="备份与迁移">
        <Field
          label={
            <Tooltip text="把数据库、缩略图、元数据打成一个 zip，换机器时导入即可还原。">
              导出数据包
            </Tooltip>
          }
          description="数据库、缩略图与元数据打包成 zip"
        >
          <button
            type="button"
            className="btn shrink-0"
            disabled={migrating}
            onClick={onExportBundle}
          >
            选择目录并导出…
          </button>
        </Field>
        <Field
          label={
            <Tooltip text="导入前会自动备份现有库；缩略图/元数据按同名合并覆盖。">
              导入数据包
            </Tooltip>
          }
          description="替换当前库，执行前自动备份"
        >
          <button
            type="button"
            className="btn btn-danger shrink-0"
            disabled={migrating}
            onClick={onChooseBundle}
          >
            选择数据包…
          </button>
        </Field>
        <Field label="重新关联图片路径" description="图片搬家后按新位置重新关联">
          <button
            type="button"
            className="btn shrink-0"
            disabled={migrating}
            onClick={onRelink}
          >
            重新关联…
          </button>
        </Field>
        <Field
          label={
            <Tooltip text="先选择旧项目所在目录，再复制其中的 archive.db、缩略图与元数据（旧目录只读）。">
              导入旧项目数据
            </Tooltip>
          }
          description="从旧目录复制 archive.db、缩略图与元数据"
        >
          <button
            type="button"
            className="btn shrink-0"
            disabled={migrating}
            onClick={onPickLegacySource}
          >
            选择目录…
          </button>
        </Field>

        {migrating && <p className="mt-2 text-micro text-text-2">处理中…</p>}
        {migrationError && (
          <p className="mt-1 break-all text-micro text-danger">{migrationError}</p>
        )}
        {migrationNotice && (
          <p className="mt-1 break-all text-micro text-text-2">{migrationNotice}</p>
        )}
      </SectionCard>
    </div>
  );
}