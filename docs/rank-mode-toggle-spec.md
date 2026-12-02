# 排行榜榜单切换改为并排按钮 · 施工规格

> 目标：排行榜页的「榜单」下拉改为与推荐页「推荐 / R18 发现」一致的并排 TriButton 布局；
> 保留「自定义榜单」弹窗能力。不改榜单数据、排序、IPC、状态持久化。

## 1. 样式支撑（global.css）

新增隐藏横向滚动条的工具类（设置页顶栏之外仅此处使用）：

```css
/* 顶栏横向滚动容器：内容超宽时横滚，但不显示滚动条 */
.scroll-x-hidden {
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.scroll-x-hidden::-webkit-scrollbar {
  display: none;
}
```

放在 `global.css` 现有工具类区域（`.truncate-1` 附近）。

## 2. `src/components/online/OnlineTopbar.tsx` — RankModeMenu 改造

把现有 `RankModeMenu`（约 123-193 行）整体替换为：

```tsx
function RankModeMenu() {
  const mode = useUi((state) => state.onlineRankMode);
  const modes = useUi((state) => state.onlineRankModes);
  const setMode = useUi((state) => state.setOnlineRankMode);
  const setModes = useUi((state) => state.setOnlineRankModes);

  const [customOpen, setCustomOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>(modes);
  // 只显示用户勾选过的榜单，顺序按官方顺序
  const visible = RANK_MODES.filter(({ key }) => modes.includes(key));

  return (
    <>
      <div className="scroll-x-hidden flex min-w-0 items-center gap-1 overflow-x-auto">
        {visible.map(({ key, label }) => (
          <TriButton
            key={key}
            className="shrink-0"
            active={mode === key}
            onClick={() => setMode(key)}
          >
            {label}
          </TriButton>
        ))}
        <IconButton
          className="shrink-0"
          label="自定义榜单"
          onClick={() => {
            setDraft(modes);
            setCustomOpen(true);
          }}
        >
          <SlidersHorizontal size={14} />
        </IconButton>
      </div>

      <Dialog
        open={customOpen}
        title="自定义榜单"
        confirmLabel="保存"
        onConfirm={() => {
          setModes(draft);
          setCustomOpen(false);
        }}
        onCancel={() => setCustomOpen(false)}
      >
        <div className="flex flex-col gap-3">
          <p className="text-micro text-text-2">
            勾选要出现在榜单菜单里的模式，至少保留一个。设置会记住。
          </p>
          <div className="flex flex-wrap gap-2">
            {RANK_MODES.map(({ key, label }) => (
              <TriButton
                key={key}
                active={draft.includes(key)}
                onClick={() =>
                  setDraft((previous) =>
                    previous.includes(key)
                      ? previous.filter((item) => item !== key)
                      : [...previous, key],
                  )
                }
              >
                {label}
              </TriButton>
            ))}
          </div>
        </div>
      </Dialog>
    </>
  );
}
```

要点：
- 弹窗内提示文案「勾选要出现在榜单菜单里的模式」改为「勾选要出现在排行榜顶栏的榜单，至少保留一个。设置会记住。」（与新交互一致）。
- 图标用 `SlidersHorizontal`（lucide），import 增加；`IconButton` 从 `../ui` 引入（该文件已 import `TriButton`，补 `IconButton`）。
- 删除 RankModeMenu 内已不再使用的 `Menu`/`MenuItem` 调用；**`Menu` 与 `MenuItem` 组件本身保留**（SearchFilters 仍在用），不要删除组件定义。
- `ChevronDown` 仍被 `Menu` 使用，import 保留。

## 3. 不改动

- store 的 `onlineRankMode` / `onlineRankModes` / `setOnlineRankModes` 逻辑与持久化。
- `rankModes.ts` 的榜单定义与默认值。
- 推荐页 `RecommendModeToggle`、关注页 `FollowRestrictToggle`。
- 搜索筛选区的 Menu 下拉。
- 顶栏高度与布局结构。

## 4. 验收

1. `pnpm build` 通过。
2. 排行榜页顶栏显示并排榜单按钮（默认 日榜/周榜/月榜）+ 右侧自定义图标按钮；激活项为 accent-soft 底 + accent-text 字（与推荐页完全一致）。
3. 点击自定义图标打开「自定义榜单」弹窗；勾选后保存，顶栏按钮同步增减；至少保留一个的约束仍生效；重启后保持（沿用 store 持久化，无需改）。
4. 勾选全部 10 个榜单后，按钮组横向滚动且看不到滚动条，不撑破顶栏、不换行。
5. `grep -n "Menu" src/components/online/OnlineTopbar.tsx` 中 `Menu` 组件定义与 SearchFilters 用法保留；RankModeMenu 内无 Menu 调用。
6. 无颜色字面量、无布局回归。

## 5. 非目标
- 不做"超过 N 个折叠进更多菜单"（用户已确认不需要）。
- 不改榜单接口、不改推荐/关注页。
