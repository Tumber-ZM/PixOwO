# 设置页选项说明全面 Tooltip 化 · 施工规格

> 目标：设置页不再有常驻的选项说明小字，所有说明统一为「label 右侧 info 图标 + hover/focus 显示 tooltip」。
> 不改任何设置逻辑、字段、IPC、布局结构；只改说明的呈现方式。

## 1. 原语改造

### 1.1 `src/components/common/Tooltip.tsx`
- Props 增加可选 `underline?: boolean`（默认 `true`，保持现有调用行为不变）。
- 触发 span 的 className 改为条件拼接：
  - `underline === true`（默认）：保留现有 `underline decoration-dotted decoration-line-hover underline-offset-4`
  - `underline === false`：去掉这三个下划线相关类，其余（`inline-flex cursor-help items-center self-start`、tabIndex、事件）不变。

### 1.2 `src/components/ui/Field.tsx`
改为（完整替换文件内容）：

```tsx
import { Info } from "lucide-react";
import type { ReactNode } from "react";

import { Tooltip } from "../common/Tooltip";

export interface FieldProps {
  label: ReactNode;
  /** 选项说明：统一以 label 右侧 info 图标的 tooltip 展示，不再常驻占行 */
  description?: string;
  children: ReactNode;
}

/** 设置行：左侧标签（说明收进 tooltip），右侧控件；样式见 global.css 的 `.field`。 */
export function Field({ label, description, children }: FieldProps) {
  return (
    <div className="field">
      <div className="min-w-0">
        <div className="text-body text-text">
          {description ? (
            <Tooltip text={description} underline={false}>
              <span className="inline-flex items-center gap-1">
                {label}
                <Info size={12} className="shrink-0 text-text-3" aria-hidden />
              </span>
            </Tooltip>
          ) : (
            label
          )}
        </div>
      </div>
      <div className="flex min-w-0 items-center justify-end">{children}</div>
    </div>
  );
}
```

要点：`description` 类型由 `ReactNode` 收紧为 `string`（现有调用全部是字符串字面量，已核对）。

### 1.3 `src/components/ui/SectionCard.tsx`
同样处理 section 级说明（同样收紧为 `string`）：

```tsx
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
```

## 2. 清除所有手包 Tooltip，统一改 description

以下 11 处目前是 `label={<Tooltip text="…">文字</Tooltip>}`，全部改为 `label="文字"` + `description="…"`。
最终文本按下表逐字写入（已做去重合并，**不要另写文案**）：

| 文件 | label | description 最终文本 |
| --- | --- | --- |
| GeneralSection.tsx | 图片目录 | 扫描图片时直接从这个目录读取；「收藏订阅」下载的图片也落到这里。文件名需包含 7–10 位 Pixiv 作品 ID，多图作品请用 123123_p0、123123_p1 这样的页码后缀命名，否则会被当作本地文件单独入库。 |
| NetworkSection.tsx | Pixiv Refresh Token | token 只保存在本机 settings.json；在线浏览、同步元数据与「收藏订阅」下载都需要它。 |
| NetworkSection.tsx | 本地任务请求间隔 | 同步元数据与订阅下载每次请求之间的等待时间，默认 200 毫秒；0 表示不限速。 |
| NetworkSection.tsx | 本地下载并发 | 同时下载的图片数量（1–8），默认 2。数值越大越快，也越容易触发 Pixiv 限流。 |
| NetworkSection.tsx | 在线浏览请求间隔 | 两次在线接口请求之间的最小间隔（200–2000 毫秒），默认 600。调大更不容易触发风控。仅在线模式。 |
| NetworkSection.tsx | 在线图片并发 | 在线图片同时请求数量（1–8），默认 4。和下载队列的并发分开算。仅在线模式。 |
| BrowseSection.tsx | 列表画质 | 列表缩略图：中图 540px 单张约 45 KB，大图 1200px 约 195 KB，原图可达数 MB。 |
| BrowseSection.tsx | 详情画质 | 查看器用的清晰度：大图 1200px 已够看清；原图单张可能十几 MB，按页加载。 |
| StorageSection.tsx | 导出数据包 | 把数据库、缩略图、元数据打成一个 zip，换机器时导入即可还原。 |
| StorageSection.tsx | 导入数据包 | 导入前会自动备份现有库；缩略图/元数据按同名合并覆盖。 |
| StorageSection.tsx | 导入旧项目数据 | 先选择旧项目所在目录，再复制其中的 archive.db、缩略图与元数据（旧目录只读）。 |

改完后各文件不再需要 `Tooltip` 的 import（除非 §3 之外还有使用）；逐个文件删除未使用的 import，保证 `pnpm build`（tsc 会报未使用）通过。

## 3. 已有 description 的字段：保持不动（自动变成 tooltip）

以下字段已有 `description`，改造 §1.2 后自动变为 tooltip，**无需改动调用处**：
- GeneralSection：主题（侧栏的主题按钮可快速切换）
- BrowseSection：安全模式、收藏后自动下载
- StorageSection：在线图片缓存、重新关联图片路径
- AboutSection：检查更新
- BrowseSection 的 SectionCard「屏蔽规则」description（长说明自动变 title tooltip）

## 4. 验收

1. `pnpm build` 通过（tsc 无未使用 import 报错）。
2. 设置页五个页签中，**不再有任何常驻的选项说明小字**：`grep -rn "text-micro text-text-2" src/components/settings/sections/*.tsx` 的输出应只剩非说明性质的内容（如"处理中…"、错误提示、规则计数等），逐条说明理由。
3. 每个带说明的 label 右侧有 12px info 图标；hover 或键盘 Tab 聚焦时显示 tooltip；tooltip 不被面板滚动裁剪（Tooltip 已用 portal）。
4. `grep -rn "label={" src/components/settings/sections/*.tsx` 中不再有 `<Tooltip` 包裹写法，应为 0。
5. 不改任何设置值、保存逻辑、IPC、字段顺序、布局类。

## 5. 非目标
- 不改 Tooltip 的定位/边界算法。
- 不改设置页以外的地方（查看器等已有 Tooltip 用法保留）。
- 不新增设置项。
