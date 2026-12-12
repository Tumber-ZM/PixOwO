import { useEffect, useState } from "react";
import { Search } from "lucide-react";

import { OnlineFeed } from "../../components/online/OnlineFeed";
import { useOnlineAuth } from "../../components/online/OnlineAuth";
import { ONLINE_LABELS } from "../../components/online/nav";
import { CMD, call } from "../../lib/ipc";
import { TriButton } from "../../components/ui";
import { useUi } from "../../stores/ui";
import type { OnlinePage } from "../../types/ipc";
import { OnlineEmpty } from "./OnlineEmpty";

const HISTORY_KEY = "pixowo.online-search-history";
const HISTORY_LIMIT = 12;

function readHistory(): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string").slice(0, HISTORY_LIMIT);
  } catch {
    return [];
  }
}

function writeHistory(words: string[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(words));
  } catch {
    // 存储被禁用时只是没有历史，不影响搜索
  }
}

/**
 * 搜索：关键词与筛选（范围/排序/收藏量/日期）都在顶栏，
 * 这里只负责结果列表和最近搜索。
 */
export function SearchView() {
  const { hasToken } = useOnlineAuth();
  const query = useUi((state) => state.onlineQuery);
  const submitOnlineQuery = useUi((state) => state.submitOnlineQuery);
  const openViewer = useUi((state) => state.openOnlineViewer);
  const active = useUi((state) => state.mode === "online" && state.onlineView === "search");
  const refreshSignal = useUi((state) => state.onlineViewActivate.search);

  const target = useUi((state) => state.onlineSearchTarget);
  const sort = useUi((state) => state.onlineSearchSort);
  const bookmarkMin = Number(useUi((state) => state.onlineSearchBookmarkMin)) || 0;
  const startDate = useUi((state) => state.onlineSearchStart);
  const endDate = useUi((state) => state.onlineSearchEnd);

  const [history, setHistory] = useState<string[]>(readHistory);

  // 每次真正搜一个词就记一笔，重复的提到最前
  useEffect(() => {
    const word = query.trim();
    if (!word) return;
    setHistory((previous) => {
      const next = [word, ...previous.filter((item) => item !== word)].slice(0, HISTORY_LIMIT);
      writeHistory(next);
      return next;
    });
  }, [query]);

  if (!hasToken) {
    return <OnlineEmpty label={ONLINE_LABELS.search} icon={Search} query={query} />;
  }

  if (!query.trim()) {
    return (
      <div className="page-content flex flex-col gap-4">
        <p className="text-subheading text-text">搜索 Pixiv</p>
        <p className="text-micro text-text-2">
          在顶栏输入关键词后回车。右侧可以调搜索范围、排序、收藏量下限和日期区间。
        </p>
        {history.length > 0 && (
          <div className="flex flex-col gap-2">
            <p className="text-micro text-text-3">最近搜索</p>
            <div className="flex flex-wrap gap-2">
              {history.map((word) => (
                <TriButton key={word} active={false} onClick={() => submitOnlineQuery(word)}>
                  {word}
                </TriButton>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <OnlineFeed
      feedKey={`search:${query}:${target}:${sort}:${bookmarkMin}:${startDate}:${endDate}`}
      active={active}
      bookmarkMin={bookmarkMin}
      refreshSignal={refreshSignal}
      load={(cursor) =>
        call<OnlinePage>(CMD.onlineSearch, {
          word: query,
          sort,
          target,
          startDate: startDate || null,
          endDate: endDate || null,
          bookmarkMin: bookmarkMin || null,
          cursor,
        })
      }
      onOpen={openViewer}
      emptyTitle="没有搜到作品"
      emptyHint="换个关键词、放宽筛选，或用日文原名再试一次。"
      onClearSearch={() => submitOnlineQuery("")}
    />
  );
}
