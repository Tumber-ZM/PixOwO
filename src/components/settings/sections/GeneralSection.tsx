import { Field, SectionCard, SegmentedControl, Switch } from "../../ui";
import { Tooltip } from "../../common/Tooltip";
import { useUi, type Theme } from "../../../stores/ui";

const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
];

export interface GeneralSectionProps {
  dir: string;
  onDirChange: (value: string) => void;
  onPickDirectory: () => void;
  checkOnStart: boolean;
  onCheckOnStartChange: (value: boolean) => void;
}

/** 通用：图片目录、外观与启动行为。 */
export function GeneralSection({
  dir,
  onDirChange,
  onPickDirectory,
  checkOnStart,
  onCheckOnStartChange,
}: GeneralSectionProps) {
  const theme = useUi((state) => state.theme);
  const setTheme = useUi((state) => state.setTheme);

  return (
    <div className="flex flex-col gap-5">
      <SectionCard title="图片目录">
        <Field
          label={
            <Tooltip text="扫描图片时直接从这个目录读取；「收藏订阅」下载的图片也落到这里。文件名需包含 7–10 位 Pixiv 作品 ID，多图作品请用 123123_p0、123123_p1 这样的页码后缀命名，否则会被当作本地文件单独入库。">
              图片目录
            </Tooltip>
          }
        >
          <div className="flex w-[320px] max-w-full items-center gap-2">
            <div className="min-w-0 flex-1">
              <input
                className="box-input"
                placeholder="例如 D:\\Pictures\\pixiv"
                value={dir}
                onChange={(event) => onDirChange(event.currentTarget.value)}
              />
            </div>
            <button type="button" className="btn shrink-0" onClick={onPickDirectory}>
              浏览…
            </button>
          </div>
        </Field>
      </SectionCard>

      <SectionCard title="外观与启动">
        <Field label="主题" description="侧栏的主题按钮可快速切换">
          <SegmentedControl
            value={theme}
            options={THEME_OPTIONS}
            onChange={(value) => setTheme(value as Theme)}
            ariaLabel="主题"
          />
        </Field>
        <Field label="启动时检查更新">
          <Switch
            checked={checkOnStart}
            onChange={onCheckOnStartChange}
            label="启动时检查更新"
          />
        </Field>
      </SectionCard>
    </div>
  );
}