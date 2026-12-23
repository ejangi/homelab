import {
  ArrowUp,
  ChevronDown,
  Clock,
  Compass,
  LogOut,
  MoreHorizontal,
  Newspaper,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  Trash2,
  User,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  newEventId,
  type ArticleSummaryDto,
  type FeedSubscriptionDto,
  type MagazineBlockDto,
  type TopicSummaryDto,
  type UserInfo,
} from "./api/client";
import { AddFeedModal } from "./components/AddFeedModal";
import { AdminDashboard } from "./components/AdminDashboard";
import { BroadsheetLogo } from "./components/BroadsheetLogo";
import { EditorialStream } from "./components/EditorialStream";
import { FeedbackButtons } from "./components/FeedbackButtons";
import { AuthView } from "./components/AuthView";
import { InterestProfile } from "./components/InterestProfile";
import { CompactArticleRow, MagazineBlockView } from "./components/MagazineCards";
import { PublisherMark } from "./components/PublisherMark";
import { PullToRefreshIndicator, usePullToRefresh } from "./components/PullToRefresh";
import { ReaderModal, stripTrackingParams, type ReaderPrefs } from "./components/ReaderModal";
import { initExternalReadTracker, trackExternalReadStart } from "./utils/externalReadTracker";

type Tab = "today" | "topics" | "channels" | "chronological" | "profile" | "admin" | "search";

const BASE_PATH = "/news";

function parseLocation(): {
  tab: Tab;
  channelId: string | null;
  topic: string | null;
  searchQuery: string;
  articleId: string | null;
} {
  const rawPath = window.location.pathname;
  const rel = rawPath.startsWith(BASE_PATH)
    ? rawPath.slice(BASE_PATH.length)
    : rawPath;
  const segments = rel.split("/").filter(Boolean);
  const params = new URLSearchParams(window.location.search);
  const articleId = params.get("article");

  if (segments[0] === "topics") {
    return {
      tab: "topics",
      channelId: null,
      topic: segments[1] ? decodeURIComponent(segments[1]) : null,
      searchQuery: "",
      articleId,
    };
  }
  if (segments[0] === "channels") {
    return {
      tab: "channels",
      channelId: segments[1] ? decodeURIComponent(segments[1]) : null,
      topic: null,
      searchQuery: "",
      articleId,
    };
  }
  if (segments[0] === "chronological") {
    return { tab: "chronological", channelId: null, topic: null, searchQuery: "", articleId };
  }
  if (segments[0] === "profile") {
    return { tab: "profile", channelId: null, topic: null, searchQuery: "", articleId };
  }
  if (segments[0] === "admin") {
    return { tab: "admin", channelId: null, topic: null, searchQuery: "", articleId };
  }
  if (segments[0] === "search") {
    return {
      tab: "search",
      channelId: null,
      topic: null,
      searchQuery: params.get("q") || "",
      articleId,
    };
  }
  return { tab: "today", channelId: null, topic: null, searchQuery: "", articleId };
}

function buildRoutePath(
  tab: Tab,
  opts?: { channelId?: string | null; topic?: string | null; q?: string }
): string {
  switch (tab) {
    case "today":
      return `${BASE_PATH}/`;
    case "topics":
      return opts?.topic
        ? `${BASE_PATH}/topics/${encodeURIComponent(opts.topic)}`
        : `${BASE_PATH}/topics`;
    case "channels":
      return opts?.channelId
        ? `${BASE_PATH}/channels/${encodeURIComponent(opts.channelId)}`
        : `${BASE_PATH}/channels`;
    case "chronological":
      return `${BASE_PATH}/chronological`;
    case "profile":
      return `${BASE_PATH}/profile`;
    case "admin":
      return `${BASE_PATH}/admin`;
    case "search":
      return opts?.q
        ? `${BASE_PATH}/search?q=${encodeURIComponent(opts.q)}`
        : `${BASE_PATH}/search`;
  }
}

const READER_PREFS_KEY = "broadsheet_reader_prefs";
const UPDATE_POLL_INTERVAL_MS = 30 * 60 * 1000;
const RESUME_REFRESH_STALE_MS = 5 * 60 * 1000;

const THEME_META_COLORS: Record<ReaderPrefs["theme"], string> = {
  light: "#f6f5f2",
  sepia: "#f1e7d0",
  dark: "#0f1012",
};

function loadReaderPrefs(): ReaderPrefs {
  try {
    const raw = localStorage.getItem(READER_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const theme =
        parsed.theme === "sepia" || parsed.theme === "dark" ? parsed.theme : "light";
      const fontSize =
        typeof parsed.fontSize === "number" && parsed.fontSize >= 15 && parsed.fontSize <= 26
          ? parsed.fontSize
          : 19;
      return { theme, fontSize };
    }
  } catch {
    // ignore storage errors
  }
  return { theme: "light", fontSize: 19 };
}

export const App: React.FC = () => {
  const initialRoute = parseLocation();
  const [readerPrefs, setReaderPrefs] = useState<ReaderPrefs>(loadReaderPrefs);
  useEffect(() => {
    document.documentElement.dataset.theme = readerPrefs.theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", THEME_META_COLORS[readerPrefs.theme]);
    }
  }, [readerPrefs.theme]);
  const updateReaderPrefs = useCallback((next: ReaderPrefs) => {
    setReaderPrefs(next);
    try {
      localStorage.setItem(READER_PREFS_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }, []);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [tab, setTab] = useState<Tab>(initialRoute.tab);

  const [todayBlocks, setTodayBlocks] = useState<MagazineBlockDto[]>([]);
  const [rerankedByLlm, setRerankedByLlm] = useState(false);
  const [chronoArticles, setChronoArticles] = useState<ArticleSummaryDto[]>([]);
  const [chronoNextCursor, setChronoNextCursor] = useState<string | null>(null);
  const [chronoHasMore, setChronoHasMore] = useState(false);
  const [chronoLoadingMore, setChronoLoadingMore] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [feeds, setFeeds] = useState<FeedSubscriptionDto[]>([]);
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(
    initialRoute.channelId
  );
  const [selectedChannel, setSelectedChannel] = useState<FeedSubscriptionDto | null>(null);
  const [channelArticles, setChannelArticles] = useState<ArticleSummaryDto[]>([]);
  const [channelNextCursor, setChannelNextCursor] = useState<string | null>(null);
  const [channelHasMore, setChannelHasMore] = useState(false);
  const [channelLoadingMore, setChannelLoadingMore] = useState(false);
  const [topics, setTopics] = useState<TopicSummaryDto[]>([]);
  const [selectedTopic, setSelectedTopic] = useState<string | null>(initialRoute.topic);
  const [topicArticles, setTopicArticles] = useState<ArticleSummaryDto[]>([]);
  const [topicNextCursor, setTopicNextCursor] = useState<string | null>(null);
  const [topicHasMore, setTopicHasMore] = useState(false);
  const [topicLoadingMore, setTopicLoadingMore] = useState(false);
  const [topicAffinities, setTopicAffinities] = useState<Record<string, number>>({});
  const [feedAffinities, setFeedAffinities] = useState<Record<string, number>>({});
  const [topicFilter, setTopicFilter] = useState("");
  const [topicSort, setTopicSort] = useState<"unread" | "boosted" | "alpha">("unread");
  const [searchQuery, setSearchQuery] = useState(initialRoute.searchQuery);
  const [searchResults, setSearchResults] = useState<ArticleSummaryDto[]>([]);

  const [openArticleId, setOpenArticleId] = useState<string | null>(initialRoute.articleId);
  const [showAddFeed, setShowAddFeed] = useState(false);
  const [viewLoading, setViewLoading] = useState(true);
  const [backgroundRefreshing, setBackgroundRefreshing] = useState(false);
  const [pendingNewCount, setPendingNewCount] = useState(0);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const routeKeyRef = useRef<string>(
    buildRoutePath(initialRoute.tab, {
      channelId: initialRoute.channelId,
      topic: initialRoute.topic,
      q: initialRoute.searchQuery || undefined,
    })
  );
  const lastFetchedAtRef = useRef<number>(Date.now());
  const knownArticleIdsRef = useRef<Set<string>>(new Set());
  const openArticleIdRef = useRef<string | null>(openArticleId);
  const showAddFeedRef = useRef<boolean>(showAddFeed);
  openArticleIdRef.current = openArticleId;
  showAddFeedRef.current = showAddFeed;

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAccountMenuOpen(false);
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const openModalArticle = useCallback(
    (id: string | null, opts?: { replace?: boolean }) => {
      setOpenArticleId(id);
      const url = new URL(window.location.href);
      if (id) {
        url.searchParams.set("article", id);
      } else {
        url.searchParams.delete("article");
      }
      const next = `${url.pathname}${url.search}`;
      if (window.location.pathname + window.location.search !== next) {
        if (opts?.replace) {
          window.history.replaceState({}, "", next);
        } else {
          window.history.pushState({}, "", next);
        }
      }
    },
    []
  );

  useEffect(() => {
    if ("scrollRestoration" in window.history) {
      window.history.scrollRestoration = "manual";
    }
  }, []);

  const navigate = useCallback(
    (
      nextTab: Tab,
      opts?: { channelId?: string | null; topic?: string | null; q?: string }
    ) => {
      const nextUrl = buildRoutePath(nextTab, opts);
      if (window.location.pathname + window.location.search !== nextUrl) {
        scrollPositionsRef.current.set(routeKeyRef.current, window.scrollY);
        routeKeyRef.current = nextUrl;
        window.history.pushState({}, "", nextUrl);
        window.scrollTo(0, 0);
      } else {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
      setTab(nextTab);
      if (nextTab === "channels") {
        const cid = opts?.channelId ?? null;
        setSelectedChannelId(cid);
        if (!cid) setSelectedChannel(null);
      } else {
        setSelectedChannelId(null);
        setSelectedChannel(null);
      }
      if (nextTab === "topics" && opts?.topic !== undefined) {
        setSelectedTopic(opts.topic);
      }
      if (nextTab === "search" && opts?.q !== undefined) {
        setSearchQuery(opts.q);
      }
    },
    []
  );

  useEffect(() => {
    const onPopState = () => {
      const route = parseLocation();
      const nextRouteKey = buildRoutePath(route.tab, {
        channelId: route.channelId,
        topic: route.topic,
        q: route.searchQuery || undefined,
      });
      const routeChanged = nextRouteKey !== routeKeyRef.current;
      if (routeChanged) {
        scrollPositionsRef.current.set(routeKeyRef.current, window.scrollY);
        routeKeyRef.current = nextRouteKey;
      }
      setTab(route.tab);
      setSelectedChannelId(route.channelId);
      if (!route.channelId) setSelectedChannel(null);
      setSelectedTopic(route.topic);
      setSearchQuery(route.searchQuery);
      setOpenArticleId(route.articleId);
      if (routeChanged) {
        const savedY = scrollPositionsRef.current.get(nextRouteKey) ?? 0;
        requestAnimationFrame(() => {
          window.scrollTo(0, savedY);
        });
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const inviteToken = new URLSearchParams(window.location.search).get("token");

  useEffect(() => {
    api
      .me()
      .then((u) => setUser(u))
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true));
  }, []);

  const loadCurrentView = useCallback(async () => {
    if (!user) return;
    setViewLoading(true);
    try {
      if (tab === "today") {
        const [data, mem] = await Promise.all([
          api.feedToday(),
          api.getMemory().catch(() => null),
        ]);
        setTodayBlocks(data.blocks);
        setRerankedByLlm(data.reranked_by_llm);
        knownArticleIdsRef.current = new Set(
          data.blocks.flatMap((b) => b.articles.map((a) => a.id))
        );
        if (mem) {
          const map: Record<string, number> = {};
          for (const a of mem.affinities) {
            if (a.entity_type === "topic") map[a.entity_value] = a.score;
          }
          setTopicAffinities(map);
        }
      } else if (tab === "chronological") {
        const data = await api.feedChronological(unreadOnly);
        setChronoArticles(data.articles);
        setChronoNextCursor(data.next_cursor);
        setChronoHasMore(data.has_more);
        knownArticleIdsRef.current = new Set(data.articles.map((a) => a.id));
      } else if (tab === "channels") {
        const [list, mem] = await Promise.all([
          api.listFeeds(),
          api.getMemory().catch(() => null),
        ]);
        setFeeds(list);
        if (mem) {
          const fMap: Record<string, number> = {};
          for (const a of mem.affinities) {
            if (a.entity_type === "feed") fMap[a.entity_value] = a.score;
          }
          setFeedAffinities(fMap);
        }
        if (selectedChannelId) {
          const found = list.find((f) => f.feed_id === selectedChannelId) || null;
          setSelectedChannel(found);
          if (found) {
            const ch = await api.feedChannel(found.feed_id, false);
            setChannelArticles(ch.articles);
            setChannelNextCursor(ch.next_cursor);
            setChannelHasMore(ch.has_more);
            knownArticleIdsRef.current = new Set(ch.articles.map((a) => a.id));
          } else {
            setChannelArticles([]);
            setChannelNextCursor(null);
            setChannelHasMore(false);
          }
        } else {
          setSelectedChannel(null);
          setChannelArticles([]);
          setChannelNextCursor(null);
          setChannelHasMore(false);
        }
      } else if (tab === "topics") {
        const [list, mem] = await Promise.all([api.listTopics(), api.getMemory()]);
        setTopics(list);
        const affMap: Record<string, number> = {};
        for (const a of mem.affinities) {
          if (a.entity_type === "topic") affMap[a.entity_value] = a.score;
        }
        setTopicAffinities(affMap);
        if (selectedTopic) {
          const arts = await api.feedTopic(selectedTopic);
          setTopicArticles(arts.articles);
          setTopicNextCursor(arts.next_cursor);
          setTopicHasMore(arts.has_more);
          knownArticleIdsRef.current = new Set(arts.articles.map((a) => a.id));
        } else {
          setTopicArticles([]);
          setTopicNextCursor(null);
          setTopicHasMore(false);
        }
      } else if (tab === "search" && searchQuery.trim()) {
        const res = await api.search(searchQuery.trim());
        setSearchResults(res.articles);
      }
      lastFetchedAtRef.current = Date.now();
      setPendingNewCount(0);
    } finally {
      setViewLoading(false);
    }
  }, [user, tab, unreadOnly, selectedChannelId, selectedTopic, searchQuery]);

  useEffect(() => {
    setPendingNewCount(0);
    loadCurrentView().catch(() => {});
  }, [loadCurrentView]);

  const checkForNewItems = useCallback(async () => {
    if (!user || document.visibilityState === "hidden") return;
    try {
      let fetchedIds: string[] = [];
      if (tab === "today") {
        const data = await api.feedToday();
        fetchedIds = Array.from(
          new Set(data.blocks.flatMap((b) => b.articles.map((a) => a.id)))
        );
      } else if (tab === "chronological") {
        const data = await api.feedChronological(unreadOnly);
        fetchedIds = data.articles.map((a) => a.id);
      } else if (tab === "channels" && selectedChannelId) {
        const data = await api.feedChannel(selectedChannelId, false);
        fetchedIds = data.articles.map((a) => a.id);
      } else if (tab === "topics" && selectedTopic) {
        const data = await api.feedTopic(selectedTopic);
        fetchedIds = data.articles.map((a) => a.id);
      } else {
        const data = await api.feedChronological(false);
        fetchedIds = data.articles.map((a) => a.id);
      }

      if (knownArticleIdsRef.current.size === 0) {
        knownArticleIdsRef.current = new Set(fetchedIds);
        return;
      }

      let newCount = 0;
      for (const id of fetchedIds) {
        if (!knownArticleIdsRef.current.has(id)) {
          newCount += 1;
        }
      }
      if (newCount > 0) {
        setPendingNewCount(newCount);
      }
    } catch {
      // ignore transient background check errors
    }
  }, [user, tab, unreadOnly, selectedChannelId, selectedTopic]);

  const refreshCurrentView = useCallback(async () => {
    setPendingNewCount(0);
    await loadCurrentView();
  }, [loadCurrentView]);

  const handleApplyNewItems = useCallback(() => {
    setPendingNewCount(0);
    window.scrollTo({ top: 0, behavior: "smooth" });
    setBackgroundRefreshing(true);
    loadCurrentView()
      .catch(() => {})
      .finally(() => setBackgroundRefreshing(false));
  }, [loadCurrentView]);

  // Periodic 30-minute background update check
  useEffect(() => {
    if (!user) return;
    const timer = window.setInterval(() => {
      checkForNewItems().catch(() => {});
    }, UPDATE_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [user, checkForNewItems]);

  // Auto-refresh (or show update pill) when returning from hibernation / background
  useEffect(() => {
    if (!user) return;

    const handleResume = () => {
      if (document.visibilityState !== "visible") return;
      const elapsed = Date.now() - lastFetchedAtRef.current;
      if (elapsed < RESUME_REFRESH_STALE_MS) return;

      const modalOpen = Boolean(openArticleIdRef.current || showAddFeedRef.current);
      const isFeedTab =
        tab === "today" || tab === "chronological" || tab === "topics" || tab === "channels";

      if (!modalOpen && isFeedTab && window.scrollY < 120) {
        setBackgroundRefreshing(true);
        loadCurrentView()
          .catch(() => {})
          .finally(() => setBackgroundRefreshing(false));
      } else {
        checkForNewItems().catch(() => {});
      }
    };

    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        handleResume();
      }
    };

    document.addEventListener("visibilitychange", handleResume);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      document.removeEventListener("visibilitychange", handleResume);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [user, tab, loadCurrentView, checkForNewItems]);

  const pullToRefresh = usePullToRefresh(
    Boolean(user && !openArticleId && !showAddFeed && !moreMenuOpen),
    refreshCurrentView
  );

  useEffect(() => {
    if (!user) return;
    return initExternalReadTracker();
  }, [user]);

  const handleOpenArticle = (a: ArticleSummaryDto) => {
    if (a.is_paywalled) {
      trackExternalReadStart(a.id);
      window.open(stripTrackingParams(a.canonical_url), "_blank", "noopener,noreferrer");
      api
        .sendEvents([
          {
            event_id: newEventId(),
            article_id: a.id,
            occurred_at: new Date().toISOString(),
            type: "mark_read",
          },
        ])
        .catch(() => {});
      return;
    }
    openModalArticle(a.id);
  };

  const patchArticleInLists = useCallback(
    (articleId: string, patch: Partial<ArticleSummaryDto>) => {
      const apply = (list: ArticleSummaryDto[]) =>
        list.map((item) => (item.id === articleId ? { ...item, ...patch } : item));
      setTodayBlocks((prev) =>
        prev.map((block) => ({ ...block, articles: apply(block.articles) }))
      );
      setChronoArticles(apply);
      setChannelArticles(apply);
      setTopicArticles(apply);
      setSearchResults(apply);
    },
    []
  );

  const handleFeedback = (a: ArticleSummaryDto, value: number) => {
    // Immediate optimistic update so icon fills & animates without waiting on network
    patchArticleInLists(a.id, { explicit_feedback: value });
    api
      .sendEvents([
        {
          event_id: newEventId(),
          article_id: a.id,
          occurred_at: new Date().toISOString(),
          type: "explicit_feedback",
          feedback_value: value,
        },
      ])
      .catch(() => {
        patchArticleInLists(a.id, { explicit_feedback: a.explicit_feedback });
      });
  };

  const handleBookmark = (a: ArticleSummaryDto) => {
    const nextBookmarkedAt = a.bookmarked_at ? null : new Date().toISOString();
    patchArticleInLists(a.id, { bookmarked_at: nextBookmarkedAt });
    api
      .sendEvents([
        {
          event_id: newEventId(),
          article_id: a.id,
          occurred_at: new Date().toISOString(),
          type: a.bookmarked_at ? "unbookmark" : "bookmark",
        },
      ])
      .catch(() => {
        patchArticleInLists(a.id, { bookmarked_at: a.bookmarked_at });
      });
  };

  const loadMoreChronological = useCallback(async () => {
    if (chronoLoadingMore || !chronoHasMore || !chronoNextCursor) return;
    setChronoLoadingMore(true);
    try {
      const data = await api.feedChronological(unreadOnly, chronoNextCursor);
      setChronoArticles((prev) => {
        const seen = new Set(prev.map((a) => a.id));
        const next = data.articles.filter((a) => !seen.has(a.id));
        return [...prev, ...next];
      });
      setChronoNextCursor(data.next_cursor);
      setChronoHasMore(data.has_more);
    } finally {
      setChronoLoadingMore(false);
    }
  }, [chronoLoadingMore, chronoHasMore, chronoNextCursor, unreadOnly]);

  const loadMoreChannel = useCallback(async () => {
    if (
      !selectedChannel ||
      channelLoadingMore ||
      !channelHasMore ||
      !channelNextCursor
    ) {
      return;
    }
    setChannelLoadingMore(true);
    try {
      const data = await api.feedChannel(
        selectedChannel.feed_id,
        false,
        channelNextCursor
      );
      setChannelArticles((prev) => {
        const seen = new Set(prev.map((a) => a.id));
        const next = data.articles.filter((a) => !seen.has(a.id));
        return [...prev, ...next];
      });
      setChannelNextCursor(data.next_cursor);
      setChannelHasMore(data.has_more);
    } finally {
      setChannelLoadingMore(false);
    }
  }, [selectedChannel, channelLoadingMore, channelHasMore, channelNextCursor]);

  const loadMoreTopic = useCallback(async () => {
    if (!selectedTopic || topicLoadingMore || !topicHasMore || !topicNextCursor) {
      return;
    }
    setTopicLoadingMore(true);
    try {
      const data = await api.feedTopic(selectedTopic, false, topicNextCursor);
      setTopicArticles((prev) => {
        const seen = new Set(prev.map((a) => a.id));
        const next = data.articles.filter((a) => !seen.has(a.id));
        return [...prev, ...next];
      });
      setTopicNextCursor(data.next_cursor);
      setTopicHasMore(data.has_more);
    } finally {
      setTopicLoadingMore(false);
    }
  }, [selectedTopic, topicLoadingMore, topicHasMore, topicNextCursor]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setMoreMenuOpen(false);
    navigate("search", { q: searchQuery.trim() });
    const res = await api.search(searchQuery.trim());
    setSearchResults(res.articles);
  };

  const navigableArticleIds = useMemo(() => {
    const seen = new Set<string>();
    const addUnique = (ids: string[]) => {
      const out: string[] = [];
      for (const id of ids) {
        if (!seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
      return out;
    };
    if (tab === "today") {
      return addUnique(todayBlocks.flatMap((b) => b.articles.map((a) => a.id)));
    }
    if (tab === "chronological") {
      return addUnique(chronoArticles.map((a) => a.id));
    }
    if (tab === "channels" && selectedChannel) {
      return addUnique(channelArticles.map((a) => a.id));
    }
    if (tab === "topics" && selectedTopic) {
      return addUnique(topicArticles.map((a) => a.id));
    }
    if (tab === "search") {
      return addUnique(searchResults.map((a) => a.id));
    }
    return [];
  }, [
    tab,
    todayBlocks,
    chronoArticles,
    selectedChannel,
    channelArticles,
    selectedTopic,
    topicArticles,
    searchResults,
  ]);

  const openArticleIndex = openArticleId ? navigableArticleIds.indexOf(openArticleId) : -1;
  const prevArticleId = openArticleIndex > 0 ? navigableArticleIds[openArticleIndex - 1] : null;
  const nextArticleId =
    openArticleIndex >= 0 && openArticleIndex < navigableArticleIds.length - 1
      ? navigableArticleIds[openArticleIndex + 1]
      : null;

  // Prefetch next page when cycling close to the end of an infinite-scroll list
  useEffect(() => {
    if (openArticleIndex < 0) return;
    if (openArticleIndex < navigableArticleIds.length - 2) return;
    if (tab === "chronological" && chronoHasMore && !chronoLoadingMore) {
      loadMoreChronological().catch(() => {});
    } else if (tab === "channels" && selectedChannel && channelHasMore && !channelLoadingMore) {
      loadMoreChannel().catch(() => {});
    } else if (tab === "topics" && selectedTopic && topicHasMore && !topicLoadingMore) {
      loadMoreTopic().catch(() => {});
    }
  }, [
    openArticleIndex,
    navigableArticleIds.length,
    tab,
    chronoHasMore,
    chronoLoadingMore,
    loadMoreChronological,
    selectedChannel,
    channelHasMore,
    channelLoadingMore,
    loadMoreChannel,
    selectedTopic,
    topicHasMore,
    topicLoadingMore,
    loadMoreTopic,
  ]);

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setUser(null);
  };

  if (!authChecked) {
    return (
      <div className="main-container">
        <div className="magazine-stack">
          <div className="loading-banner">
            <RefreshCw size={15} className="spin" /> Loading Broadsheet…
          </div>
          <div className="skeleton skeleton-hero" />
          <div className="grid-pair">
            <div className="skeleton skeleton-card" />
            <div className="skeleton skeleton-card" />
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return <AuthView inviteToken={inviteToken} onAuthenticated={setUser} />;
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <button
            type="button"
            className="brand brand-btn"
            onClick={() => navigate("today")}
            aria-label="Broadsheet Home"
          >
            <BroadsheetLogo markSize={28} />
          </button>

          <nav className="nav-tabs" aria-label="Primary">
            <button
              className={`nav-tab ${tab === "today" ? "active" : ""}`}
              onClick={() => navigate("today")}
            >
              <Sparkles size={15} /> Today
            </button>
            <button
              className={`nav-tab ${tab === "chronological" ? "active" : ""}`}
              onClick={() => navigate("chronological")}
            >
              <Clock size={15} /> Chronological
            </button>
            <button
              className={`nav-tab ${tab === "topics" ? "active" : ""}`}
              onClick={() => navigate("topics", { topic: null })}
            >
              <Compass size={15} /> Topics
            </button>
            <button
              className={`nav-tab ${tab === "channels" ? "active" : ""}`}
              onClick={() => navigate("channels")}
            >
              <Newspaper size={15} /> Channels
            </button>
          </nav>

          <div className="topbar-actions">
            <form className="search-box" onSubmit={handleSearch}>
              <Search size={14} color="var(--text-muted)" />
              <input
                placeholder="Search stories…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </form>
            <button className="btn btn-primary" onClick={() => setShowAddFeed(true)}>
              <Plus size={15} /> Add Feed
            </button>
            <div className="account-menu-wrap" ref={accountMenuRef}>
              <button
                className="btn"
                aria-haspopup="menu"
                aria-expanded={accountMenuOpen}
                onClick={() => setAccountMenuOpen((o) => !o)}
              >
                <User size={15} />
                <span>{user.display_name}</span>
                <ChevronDown size={14} />
              </button>
              {accountMenuOpen && (
                <div className="account-dropdown" role="menu">
                  <button
                    className={`account-dropdown-item ${tab === "profile" ? "active" : ""}`}
                    role="menuitem"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      navigate("profile");
                    }}
                  >
                    <User size={15} /> Profile &amp; Settings
                  </button>
                  {user.is_admin && (
                    <button
                      className={`account-dropdown-item ${tab === "admin" ? "active" : ""}`}
                      role="menuitem"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        navigate("admin");
                      }}
                    >
                      <Shield size={15} /> Admin
                    </button>
                  )}
                  <div className="account-dropdown-divider" />
                  <button
                    className="account-dropdown-item danger"
                    role="menuitem"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      handleLogout();
                    }}
                  >
                    <LogOut size={15} /> Log Out
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      <PullToRefreshIndicator
        pullDistance={pullToRefresh.pullDistance}
        isPulling={pullToRefresh.isPulling}
        isRefreshing={pullToRefresh.isRefreshing || backgroundRefreshing}
        isArmed={pullToRefresh.isArmed}
      />

      {pendingNewCount > 0 && !pullToRefresh.isRefreshing && !backgroundRefreshing && (
        <div className="new-items-pill-wrap" role="status" aria-live="polite">
          <button
            type="button"
            className="new-items-pill"
            onClick={handleApplyNewItems}
          >
            <ArrowUp size={14} />
            <span>
              {pendingNewCount === 1
                ? "1 new story"
                : `${pendingNewCount} new stories`}
            </span>
          </button>
        </div>
      )}

      <main
        className="main-container"
        style={
          pullToRefresh.pullDistance > 0
            ? {
                transform: `translate3d(0, ${Math.round(pullToRefresh.pullDistance * 0.55)}px, 0)`,
                transition: pullToRefresh.isPulling
                  ? "none"
                  : "transform 0.25s cubic-bezier(0.22, 1, 0.36, 1)",
              }
            : undefined
        }
      >
        {tab === "today" && (
          <>
            <div className="section-header">
              <h1 className="section-title">Today</h1>
              <span className="section-subtitle">
                {new Intl.DateTimeFormat("en-AU", {
                  timeZone: "Australia/Brisbane",
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                }).format(new Date())}
                {rerankedByLlm ? " · Curated with Gemma 4" : ""}
              </span>
            </div>

            {viewLoading && todayBlocks.length === 0 ? (
              <div className="magazine-stack">
                <div className="skeleton skeleton-hero" />
                <div className="grid-pair">
                  <div className="skeleton skeleton-card" />
                  <div className="skeleton skeleton-card" />
                </div>
              </div>
            ) : todayBlocks.length === 0 ? (
              <div className="empty-state">
                <h3>Your Today edition is empty</h3>
                <p>Add an RSS feed or a Playwright-shimmed website to start curating stories.</p>
                <button className="btn btn-primary" onClick={() => setShowAddFeed(true)}>
                  <Plus size={15} /> Add Your First Feed
                </button>
              </div>
            ) : (
              <div className="magazine-stack">
                {todayBlocks.map((block, idx) => {
                  const prevTitle = idx > 0 ? todayBlocks[idx - 1].section_title : null;
                  const showSectionHeader =
                    Boolean(block.section_title) && block.section_title !== prevTitle;
                  const topicName = block.section_topic || null;
                  const topicScore = topicName ? topicAffinities[topicName] ?? 0 : 0;
                  const boostTopic = (delta: number) => {
                    if (!topicName) return;
                    setTopicAffinities((prev) => ({
                      ...prev,
                      [topicName]: (prev[topicName] ?? 0) + delta,
                    }));
                    api.adjustAffinity("topic", topicName, delta).catch(() => {});
                  };
                  return (
                    <div key={`${block.block_type}-${idx}`} className="today-block-wrap">
                      {showSectionHeader && (
                        <div className={`today-section-divider ${idx === 0 ? "first" : ""}`}>
                          <div className="today-section-heading">
                            {topicName ? (
                              <button
                                type="button"
                                className="today-section-title-btn"
                                onClick={() => navigate("topics", { topic: topicName })}
                              >
                                {block.section_title}
                              </button>
                            ) : (
                              <h2 className="today-section-title">{block.section_title}</h2>
                            )}
                            {block.section_title === "For You" && (
                              <span className="today-section-hint">Top stories picked for you</span>
                            )}
                          </div>
                          {topicName && (
                            <div className="today-section-actions">
                              <FeedbackButtons
                                variant="surface"
                                size={15}
                                value={topicScore}
                                upTitle={`More ${topicName}`}
                                downTitle={`Less ${topicName}`}
                                onThumbsUp={() => boostTopic(1.5)}
                                onThumbsDown={() => boostTopic(-1.5)}
                              />
                              <button
                                type="button"
                                className="today-section-more"
                                onClick={() => navigate("topics", { topic: topicName })}
                              >
                                See all →
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                      <MagazineBlockView
                        block={block}
                        onOpen={handleOpenArticle}
                        onOpenId={(id) => openModalArticle(id)}
                        onFeedback={handleFeedback}
                        onBookmark={handleBookmark}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {tab === "topics" && !selectedTopic && (
          <>
            <div className="section-header">
              <h1 className="section-title">Topics</h1>
              <span className="section-subtitle">
                {topics.length} topics · Boost or mute topics to tune your Today feed
              </span>
            </div>

            <div className="topics-toolbar">
              <div className="search-box" style={{ flex: 1, maxWidth: 320 }}>
                <Search size={14} color="var(--text-muted)" />
                <input
                  style={{ width: "100%" }}
                  placeholder="Filter topics…"
                  value={topicFilter}
                  onChange={(e) => setTopicFilter(e.target.value)}
                />
              </div>
              <div className="nav-tabs">
                <button
                  className={`nav-tab ${topicSort === "unread" ? "active" : ""}`}
                  onClick={() => setTopicSort("unread")}
                >
                  Most Stories
                </button>
                <button
                  className={`nav-tab ${topicSort === "boosted" ? "active" : ""}`}
                  onClick={() => setTopicSort("boosted")}
                >
                  Boosted
                </button>
                <button
                  className={`nav-tab ${topicSort === "alpha" ? "active" : ""}`}
                  onClick={() => setTopicSort("alpha")}
                >
                  A–Z
                </button>
              </div>
            </div>

            {viewLoading && topics.length === 0 ? (
              <div className="topics-grid">
                <div className="skeleton skeleton-row" />
                <div className="skeleton skeleton-row" />
                <div className="skeleton skeleton-row" />
              </div>
            ) : topics.length === 0 ? (
              <div className="empty-state">
                No topics classified yet. Articles are tagged automatically once ingested.
              </div>
            ) : (
              <div className="topics-grid">
                {[...topics]
                  .filter((t) =>
                    t.topic.toLowerCase().includes(topicFilter.trim().toLowerCase())
                  )
                  .sort((a, b) => {
                    if (topicSort === "alpha") return a.topic.localeCompare(b.topic);
                    if (topicSort === "boosted") {
                      return (
                        (topicAffinities[b.topic] ?? 0) - (topicAffinities[a.topic] ?? 0) ||
                        b.unread_count - a.unread_count
                      );
                    }
                    return b.unread_count - a.unread_count || a.topic.localeCompare(b.topic);
                  })
                  .map((t) => {
                    const score = topicAffinities[t.topic] ?? 0;
                    const boost = (delta: number) => {
                      setTopicAffinities((prev) => ({
                        ...prev,
                        [t.topic]: (prev[t.topic] ?? 0) + delta,
                      }));
                      api.adjustAffinity("topic", t.topic, delta).catch(() => {});
                    };
                    return (
                      <div key={t.topic} className="topic-card">
                        <button
                          type="button"
                          className="topic-card-main"
                          onClick={() => navigate("topics", { topic: t.topic })}
                        >
                          <div className="topic-card-title">{t.topic}</div>
                          <div className="topic-card-meta">
                            <span>{t.unread_count} unread</span>
                            <span>·</span>
                            <span>{t.article_count} total</span>
                            {score !== 0 && (
                              <span
                                className="topic-score-pill"
                                style={{
                                  color: score > 0 ? "var(--positive)" : "var(--negative)",
                                  background: score > 0 ? "var(--positive-soft)" : "var(--negative-soft)",
                                }}
                              >
                                {score > 0 ? `+${score.toFixed(1)}` : score.toFixed(1)}
                              </span>
                            )}
                          </div>
                        </button>
                        <div className="topic-card-actions">
                          <FeedbackButtons
                            variant="surface"
                            size={15}
                            value={score}
                            upTitle={`More ${t.topic}`}
                            downTitle={`Less ${t.topic}`}
                            onThumbsUp={() => boost(2)}
                            onThumbsDown={() => boost(-2)}
                          />
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}
          </>
        )}

        {tab === "topics" && selectedTopic && (
          <>
            <div className="section-header">
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <h1 className="section-title">{selectedTopic}</h1>
                {(() => {
                  const score = topicAffinities[selectedTopic] ?? 0;
                  const boost = (delta: number) => {
                    setTopicAffinities((prev) => ({
                      ...prev,
                      [selectedTopic]: (prev[selectedTopic] ?? 0) + delta,
                    }));
                    api.adjustAffinity("topic", selectedTopic, delta).catch(() => {});
                  };
                  return (
                    <FeedbackButtons
                      variant="surface"
                      size={16}
                      value={score}
                      upTitle={`More ${selectedTopic}`}
                      downTitle={`Less ${selectedTopic}`}
                      onThumbsUp={() => boost(2)}
                      onThumbsDown={() => boost(-2)}
                    />
                  );
                })()}
              </div>
              <button className="btn" onClick={() => navigate("topics", { topic: null })}>
                All Topics
              </button>
            </div>
            {viewLoading && topicArticles.length === 0 ? (
              <div className="magazine-stack">
                <div className="skeleton skeleton-row" />
                <div className="skeleton skeleton-row" />
              </div>
            ) : topicArticles.length === 0 ? (
              <div className="empty-state">No articles found for this topic.</div>
            ) : (
              <EditorialStream
                articles={topicArticles}
                hasMore={topicHasMore}
                loadingMore={topicLoadingMore}
                onLoadMore={() => loadMoreTopic().catch(() => {})}
                onOpen={handleOpenArticle}
                onOpenId={(id) => openModalArticle(id)}
                onFeedback={handleFeedback}
                onBookmark={handleBookmark}
                endLabel={`End of ${selectedTopic}`}
              />
            )}
          </>
        )}

        {tab === "channels" && !selectedChannel && (
          <>
            <div className="section-header">
              <h1 className="section-title">Channels</h1>
              <button className="btn btn-primary" onClick={() => setShowAddFeed(true)}>
                <Plus size={15} /> Add Feed
              </button>
            </div>
            {viewLoading && feeds.length === 0 ? (
              <div className="channels-grid">
                <div className="skeleton skeleton-card" />
                <div className="skeleton skeleton-card" />
                <div className="skeleton skeleton-card" />
              </div>
            ) : feeds.length === 0 ? (
              <div className="empty-state">No subscribed channels yet.</div>
            ) : (
              <div className="channels-grid">
                {feeds.map((f) => {
                  const feedScore = feedAffinities[f.feed_id] ?? 0;
                  const boostFeed = (delta: number) => {
                    setFeedAffinities((prev) => ({
                      ...prev,
                      [f.feed_id]: (prev[f.feed_id] ?? 0) + delta,
                    }));
                    api.adjustAffinity("feed", f.feed_id, delta).catch(() => {});
                  };
                  const feedTitle = f.custom_title || f.title;
                  return (
                    <div key={f.feed_id} className="channel-card">
                      <div
                        className="channel-banner"
                        style={{ background: f.brand_color_hex || "var(--brand-fallback)", cursor: "pointer" }}
                        onClick={() => navigate("channels", { channelId: f.feed_id })}
                      >
                        <PublisherMark
                          title={feedTitle}
                          logoUrl={f.logo_url}
                          logoFormat={f.logo_format}
                          onDark
                        />
                        <span className="badge badge-dark">{f.unread_count}</span>
                      </div>
                      <div className="channel-body">
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                          <span className="badge">{f.status}</span>
                          {f.shim_id && <span className="badge">shim:{f.shim_id}</span>}
                          {f.folder && <span className="badge">{f.folder}</span>}
                          {feedScore !== 0 && (
                            <span
                              className="topic-score-pill"
                              style={{
                                color: feedScore > 0 ? "var(--positive)" : "var(--negative)",
                                background: feedScore > 0 ? "var(--positive-soft)" : "var(--negative-soft)",
                              }}
                            >
                              {feedScore > 0 ? `+${feedScore.toFixed(1)}` : feedScore.toFixed(1)}
                            </span>
                          )}
                        </div>
                        {f.description && (
                          <p style={{ fontSize: "0.82rem", color: "var(--text-muted)", margin: 0 }}>
                            {f.description.slice(0, 110)}
                          </p>
                        )}
                        <div className="channel-actions">
                          <FeedbackButtons
                            variant="surface"
                            size={14}
                            value={feedScore}
                            upTitle={`Prioritise ${feedTitle} in Today`}
                            downTitle={`Show less ${feedTitle} in Today`}
                            onThumbsUp={() => boostFeed(2)}
                            onThumbsDown={() => boostFeed(-2)}
                          />
                          <div className="channel-actions-right">
                            <select
                              className="btn channel-action-btn"
                              aria-label={`Polling priority for ${feedTitle}`}
                              title="Polling priority"
                              value={
                                f.poll_interval_minutes <= 10
                                  ? 5
                                  : f.poll_interval_minutes >= 90
                                    ? 120
                                    : 30
                              }
                              onChange={async (e) => {
                                const mins = Number(e.target.value);
                                await api.updateFeed(f.feed_id, { poll_interval_minutes: mins });
                                loadCurrentView().catch(() => {});
                              }}
                              style={{ paddingRight: 8 }}
                            >
                              <option value={5}>High Priority (5m)</option>
                              <option value={30}>Standard (30m)</option>
                              <option value={120}>Relaxed (2h)</option>
                            </select>
                            <button
                              type="button"
                              className="btn channel-action-btn"
                              title={`Poll ${feedTitle} now`}
                              onClick={async () => {
                                await api.pollFeed(f.feed_id);
                                loadCurrentView().catch(() => {});
                              }}
                            >
                              <RefreshCw size={13} /> Poll
                            </button>
                            <button
                              type="button"
                              className="btn channel-action-btn"
                              title={f.is_muted ? `Unmute ${feedTitle}` : `Mute ${feedTitle}`}
                              onClick={async () => {
                                await api.updateFeed(f.feed_id, { is_muted: !f.is_muted });
                                loadCurrentView().catch(() => {});
                              }}
                            >
                              {f.is_muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                              {f.is_muted ? "Muted" : "Active"}
                            </button>
                            <button
                              type="button"
                              className="action-btn action-btn-surface"
                              title={`Unsubscribe from ${feedTitle}`}
                              onClick={async () => {
                                if (
                                  !window.confirm(
                                    `Unsubscribe from "${feedTitle}"? You can re-add it later from Add Feed.`
                                  )
                                ) {
                                  return;
                                }
                                await api.deleteFeed(f.feed_id);
                                loadCurrentView().catch(() => {});
                              }}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {tab === "channels" && selectedChannel && (
          <>
            <div className="section-header">
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <h1 className="section-title">
                  {selectedChannel.custom_title || selectedChannel.title}
                </h1>
                {(() => {
                  const feedScore = feedAffinities[selectedChannel.feed_id] ?? 0;
                  const feedTitle = selectedChannel.custom_title || selectedChannel.title;
                  const boostFeed = (delta: number) => {
                    setFeedAffinities((prev) => ({
                      ...prev,
                      [selectedChannel.feed_id]: (prev[selectedChannel.feed_id] ?? 0) + delta,
                    }));
                    api.adjustAffinity("feed", selectedChannel.feed_id, delta).catch(() => {});
                  };
                  return (
                    <FeedbackButtons
                      variant="surface"
                      size={16}
                      value={feedScore}
                      upTitle={`Prioritise ${feedTitle} in Today`}
                      downTitle={`Show less ${feedTitle} in Today`}
                      onThumbsUp={() => boostFeed(2)}
                      onThumbsDown={() => boostFeed(-2)}
                    />
                  );
                })()}
              </div>
              <button className="btn" onClick={() => navigate("channels")}>
                All Channels
              </button>
            </div>
            {viewLoading && channelArticles.length === 0 ? (
              <div className="magazine-stack">
                <div className="skeleton skeleton-hero" />
                <div className="skeleton skeleton-row" />
                <div className="skeleton skeleton-row" />
              </div>
            ) : channelArticles.length === 0 ? (
              <div className="empty-state">No articles found for this channel.</div>
            ) : (
              <EditorialStream
                articles={channelArticles}
                hasMore={channelHasMore}
                loadingMore={channelLoadingMore}
                onLoadMore={() => loadMoreChannel().catch(() => {})}
                onOpen={handleOpenArticle}
                onOpenId={(id) => openModalArticle(id)}
                onFeedback={handleFeedback}
                onBookmark={handleBookmark}
                endLabel="End of channel"
              />
            )}
          </>
        )}

        {tab === "chronological" && (
          <>
            <div className="section-header">
              <h1 className="section-title">Chronological</h1>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.875rem" }}>
                <input
                  type="checkbox"
                  checked={unreadOnly}
                  onChange={(e) => setUnreadOnly(e.target.checked)}
                />
                Unread only
              </label>
            </div>
            {viewLoading && chronoArticles.length === 0 ? (
              <div className="magazine-stack">
                <div className="skeleton skeleton-hero" />
                <div className="skeleton skeleton-row" />
                <div className="skeleton skeleton-row" />
              </div>
            ) : chronoArticles.length === 0 ? (
              <div className="empty-state">No articles found.</div>
            ) : (
              <EditorialStream
                articles={chronoArticles}
                hasMore={chronoHasMore}
                loadingMore={chronoLoadingMore}
                onLoadMore={() => loadMoreChronological().catch(() => {})}
                onOpen={handleOpenArticle}
                onOpenId={(id) => openModalArticle(id)}
                onFeedback={handleFeedback}
                onBookmark={handleBookmark}
                endLabel="End of chronological feed"
              />
            )}
          </>
        )}

        {tab === "search" && (
          <>
            <div className="section-header">
              <h1 className="section-title">
                {searchQuery.trim() ? `Search: “${searchQuery}”` : "Search"}
              </h1>
              <span className="section-subtitle">Hybrid keyword + semantic search</span>
            </div>
            <form className="search-page-form" onSubmit={handleSearch}>
              <div className="probe-input-wrap">
                <Search size={16} color="var(--text-muted)" />
                <input
                  className="probe-input"
                  placeholder="Search stories, topics, or publishers…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
              <button type="submit" className="btn btn-primary">
                Search
              </button>
            </form>
            {searchResults.length === 0 ? (
              <div className="empty-state">
                {searchQuery.trim()
                  ? "No matching stories found."
                  : "Enter a keyword or phrase above to search your stories."}
              </div>
            ) : (
              <div className="compact-list">
                {searchResults.map((a) => (
                  <CompactArticleRow
                    key={a.id}
                    article={a}
                    onOpen={handleOpenArticle}
                    onFeedback={handleFeedback}
                    onBookmark={handleBookmark}
                  />
                ))}
              </div>
            )}
          </>
        )}

        {tab === "profile" && (
          <InterestProfile
            readerPrefs={readerPrefs}
            onChangeReaderPrefs={updateReaderPrefs}
          />
        )}

        {tab === "admin" && user.is_admin && <AdminDashboard />}
      </main>

      {moreMenuOpen && (
        <div
          className="mobile-more-backdrop"
          onClick={() => setMoreMenuOpen(false)}
          role="presentation"
        >
          <div
            className="mobile-more-sheet"
            role="dialog"
            aria-label="More navigation"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mobile-more-header">
              <span className="mobile-more-user">
                <User size={15} /> {user.display_name}
              </span>
              <button
                type="button"
                className="btn-ghost mobile-more-close"
                onClick={() => setMoreMenuOpen(false)}
                aria-label="Close menu"
              >
                <X size={18} />
              </button>
            </div>

            <form className="mobile-more-search" onSubmit={handleSearch}>
              <Search size={15} color="var(--text-muted)" />
              <input
                placeholder="Search stories…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </form>

            <div className="mobile-more-list">
              <button
                type="button"
                className={`mobile-more-item ${tab === "search" ? "active" : ""}`}
                onClick={() => {
                  setMoreMenuOpen(false);
                  navigate("search", { q: searchQuery.trim() || undefined });
                }}
              >
                <Search size={18} />
                <span>Search</span>
              </button>
              <button
                type="button"
                className="mobile-more-item"
                onClick={() => {
                  setMoreMenuOpen(false);
                  setShowAddFeed(true);
                }}
              >
                <Plus size={18} />
                <span>Add Feed</span>
              </button>
              <button
                type="button"
                className={`mobile-more-item ${tab === "profile" ? "active" : ""}`}
                onClick={() => {
                  setMoreMenuOpen(false);
                  navigate("profile");
                }}
              >
                <User size={18} />
                <span>Profile &amp; Settings</span>
              </button>
              {user.is_admin && (
                <button
                  type="button"
                  className={`mobile-more-item ${tab === "admin" ? "active" : ""}`}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    navigate("admin");
                  }}
                >
                  <Shield size={18} />
                  <span>Admin</span>
                </button>
              )}
              <div className="account-dropdown-divider" />
              <button
                type="button"
                className="mobile-more-item danger"
                onClick={() => {
                  setMoreMenuOpen(false);
                  handleLogout();
                }}
              >
                <LogOut size={18} />
                <span>Log Out</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        <button
          type="button"
          className={`mobile-nav-item ${tab === "today" && !moreMenuOpen ? "active" : ""}`}
          onClick={() => {
            setMoreMenuOpen(false);
            navigate("today");
          }}
        >
          <Sparkles size={20} />
          <span>Today</span>
        </button>
        <button
          type="button"
          className={`mobile-nav-item ${tab === "chronological" && !moreMenuOpen ? "active" : ""}`}
          onClick={() => {
            setMoreMenuOpen(false);
            navigate("chronological");
          }}
        >
          <Clock size={20} />
          <span>Chrono</span>
        </button>
        <button
          type="button"
          className={`mobile-nav-item ${tab === "topics" && !moreMenuOpen ? "active" : ""}`}
          onClick={() => {
            setMoreMenuOpen(false);
            navigate("topics", { topic: null });
          }}
        >
          <Compass size={20} />
          <span>Topics</span>
        </button>
        <button
          type="button"
          className={`mobile-nav-item ${tab === "channels" && !moreMenuOpen ? "active" : ""}`}
          onClick={() => {
            setMoreMenuOpen(false);
            navigate("channels");
          }}
        >
          <Newspaper size={20} />
          <span>Channels</span>
        </button>
        <button
          type="button"
          className={`mobile-nav-item ${
            moreMenuOpen || tab === "search" || tab === "profile" || tab === "admin"
              ? "active"
              : ""
          }`}
          aria-expanded={moreMenuOpen}
          onClick={() => setMoreMenuOpen((o) => !o)}
        >
          <MoreHorizontal size={20} />
          <span>More</span>
        </button>
      </nav>

      {openArticleId && (
        <ReaderModal
          articleId={openArticleId}
          readerPrefs={readerPrefs}
          prevArticleId={prevArticleId}
          nextArticleId={nextArticleId}
          onClose={() => openModalArticle(null)}
          onOpenArticle={(id) => openModalArticle(id)}
          onNavigateArticle={(id) => openModalArticle(id, { replace: true })}
          onStateChanged={() => loadCurrentView().catch(() => {})}
        />
      )}

      {showAddFeed && (
        <AddFeedModal
          onClose={() => setShowAddFeed(false)}
          onSubscribed={() => loadCurrentView().catch(() => {})}
        />
      )}
    </div>
  );
};
