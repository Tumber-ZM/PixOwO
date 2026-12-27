import type { CacheKind, DataSizes, OnlineCacheStats } from "../../../types/ipc";
import { Button, Field, NumberField, SectionCard } from "../Controls";

function formatSize(bytes: number | undefined): string {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

const categories: [CacheKind, string][] = [
  ["avatar", "用户头像"], ["thumbnail", "列表图及其他图片"], ["preview", "高清预览"],
  ["original", "原图预览"], ["animation", "动图预览"], ["legacy", "旧版缓存"],
];

export interface StorageSectionProps {
  legacyDirectory: boolean;
  sizes: DataSizes | null;
  cacheStats: OnlineCacheStats | null;
  cacheLimit: string;
  onCacheLimitChange: (value: string) => void;
  cacheBusy: boolean;
  onClearCache: (category?: CacheKind) => void;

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
  legacyDirectory,
  sizes,
  cacheStats,
  cacheLimit,
  onCacheLimitChange,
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
        <Field label="数据库" description="当前图库数据库文件占用的磁盘空间。">
          <span className="text-label text-text-2">{formatSize(sizes?.db)}</span>
        </Field>
        <Field label="缩略图" description="用于列表预览的缩略图占用的磁盘空间。">
          <span className="text-label text-text-2">{formatSize(sizes?.thumbnails)}</span>
        </Field>
        <Field label="元数据" description="作品信息文件占用的磁盘空间。">
          <span className="text-label text-text-2">{formatSize(sizes?.metadata)}</span>
        </Field>
      </SectionCard>

      <SectionCard title="在线图片缓存" description="超出上限时按最近访问时间清理至 80%。正在显示的图片暂时保留。">
        <Field label="容量上限" description="可设为 64 至 65536 MB，保存设置后生效。">
          <div className="w-32">
            <NumberField value={cacheLimit} onChange={onCacheLimitChange} min={64} step={1}
              unit="MB" ariaLabel="在线图片缓存上限" />
          </div>
        </Field>
        <div className="border-t border-line py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body text-text tabular-nums" aria-live="polite">
              {cacheStats ? "已用 " + formatSize(cacheStats.bytes) + " · " + cacheStats.files + " 个文件" : "正在统计…"}
            </span>
            <Button disabled={cacheBusy || !cacheStats?.files} onClick={() => onClearCache()}>
              清空缓存
            </Button>
          </div>
          <div className="my-3 h-1.5 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full rounded-full bg-accent"
              style={{ width: Math.min(100, 100 * (cacheStats?.bytes ?? 0) / (Math.max(1, Number(cacheLimit) || 512) * 1048576)) + "%" }} />
          </div>
          {cacheStats && categories.map(([kind, label]) => {
            const usage = cacheStats.categories[kind];
            if (!usage) return null;
            return (
              <div key={kind} className="flex items-center gap-3 py-1 text-label">
                <span className="flex-1 text-text-2">{label}</span>
                <span className="tabular-nums text-text-2">{formatSize(usage.bytes)}</span>
                <Button aria-label={"清理" + label} disabled={cacheBusy} onClick={() => onClearCache(kind)}>清理</Button>
              </div>
            );
          })}
          <p className="mt-2 text-label text-text-2">
            清理会保留正在使用的图片，不影响已归档原图、缩略图和下载断点。
          </p>
        </div>
      </SectionCard>

      <SectionCard title="备份与迁移">
        <Field
          label="导出数据包"
          description="ZIP 包含数据库、缩略图和元数据。请另行备份原图。"
        >
          <Button
            className="shrink-0"
            disabled={migrating}
            onClick={onExportBundle}
          >
            选择目录并导出…
          </Button>
        </Field>
        <Field
          label="导入数据包"
          description={legacyDirectory
            ? "导入旧版数据包前会备份当前数据库。"
            : "仅可恢复当前图库的备份。导入前会备份当前数据库。"}
        >
          <Button
            variant="danger"
            className="shrink-0"
            disabled={migrating}
            onClick={onChooseBundle}
          >
            选择数据包…
          </Button>
        </Field>
        {legacyDirectory ? <>
          <Field label="重新关联图片路径" description="图片搬家后按新位置重新关联">
            <Button
              className="shrink-0"
              disabled={migrating}
              onClick={onRelink}
            >
              重新关联…
            </Button>
          </Field>
          <Field
            label="导入旧项目数据"
            description="先选择旧项目所在目录，再复制其中的 archive.db、缩略图与元数据（旧目录只读）。"
          >
            <Button
              className="shrink-0"
              disabled={migrating}
              onClick={onPickLegacySource}
            >
              选择目录…
            </Button>
          </Field>
        </> : (
          <p className="mt-2 text-label text-text-2">
            搬迁时请先退出软件，完整复制包含 .pixowo 的图库目录。在本机用「图库管理 → 重新定位」，换电脑后用「添加已有图库」。
          </p>
        )}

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