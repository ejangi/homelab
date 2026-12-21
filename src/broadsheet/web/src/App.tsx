import {
  Clock,
  Compass,
  LogOut,
  Newspaper,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  User,
  Volume2,
  VolumeX,
} from "lucide-react";
import React, { useCallback, useEffect, useState } from "react";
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
import { AuthView } from "./components/AuthView";
import { InterestProfile } from "./components/InterestProfile";
import { CompactArticleRow, MagazineBlockView } from "./components/MagazineCards";
import { PublisherMark } from "./components/PublisherMark";
import { ReaderModal } from "./components/ReaderModal";

type Tab = "today" | "topics" | "channels" | "chronological" | "profile" | "search";

export const App: React.FC = () => {
  const [user, setUser] = useState<UserInfo | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [tab, setTab] = useState<Tab>("today");

  const [todayBlocks, setTodayBlocks] = useState<MagazineBlockDto[]>([]);
  const [rerankedByLlm, setRerankedByLlm] = useState(false);
  const [chronoArticles, setChronoArticles] = useState<ArticleSummaryDto[]>([]);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [feeds, setFeeds] = useState<FeedSubscriptionDto[]>([]);
  const [selectedChannel, setSelectedChannel] = useState<FeedSubscriptionDto | null>(null);
  const [channelArticles, setChannelArticles] = useState<ArticleSummaryDto[]>([]);
  const [topics, setTopics] = useState<TopicSummaryDto[]>([]);
  const [selectedTopic, setSelectedTopic] = useState<string | null>(null);
  const [topicArticles, setTopicArticles] = useState<ArticleSummaryDto[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<ArticleSummaryDto[]>([]);

  const [openArticleId, setOpenArticleId] = useState<string | null>(null);
  const [showAddFeed, setShowAddFeed] = useState(false);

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
    if (tab === "today") {
      const data = await api.feedToday();
      setTodayBlocks(data.blocks);
      setRerankedByLlm(data.reranked_by_llm);
    } else if (tab === "chronological") {
      const data = await api.feedChronological(unreadOnly);
      setChronoArticles(data.articles);
    } else if (tab === "channels") {
      const list = await api.listFeeds();
      setFeeds(list);
      if (selectedChannel) {
        const ch = await api.feedChannel(selectedChannel.feed_id, false);
        setChannelArticles(ch.articles);
      }
    } else if (tab === "topics") {
      const list = await api.listTopics();
      setTopics(list);
      const activeTopic = selectedTopic || list[0]?.topic || null;
      setSelectedTopic(activeTopic);
      if (activeTopic) {
        const arts = await api.feedTopic(activeTopic);
        setTopicArticles(arts.articles);
      } else {
        setTopicArticles([]);
      }
    }
  }, [user, tab, unreadOnly, selectedChannel, selectedTopic]);

  useEffect(() => {
    loadCurrentView().catch(() => {});
  }, [loadCurrentView]);

  const handleOpenArticle = (a: ArticleSummaryDto) => {
    if (a.is_paywalled) {
      window.open(a.canonical_url, "_blank", "noopener,noreferrer");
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
    setOpenArticleId(a.id);
  };

  const handleFeedback = async (a: ArticleSummaryDto, value: number) => {
    await api.sendEvents([
      {
        event_id: newEventId(),
        article_id: a.id,
        occurred_at: new Date().toISOString(),
        type: "explicit_feedback",
        feedback_value: value,
      },
    ]);
    loadCurrentView().catch(() => {});
  };

  const handleBookmark = async (a: ArticleSummaryDto) => {
    await api.sendEvents([
      {
        event_id: newEventId(),
        article_id: a.id,
        occurred_at: new Date().toISOString(),
        type: a.bookmarked_at ? "unbookmark" : "bookmark",
      },
    ]);
    loadCurrentView().catch(() => {});
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setTab("search");
    const res = await api.search(searchQuery.trim());
    setSearchResults(res.articles);
  };

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setUser(null);
  };

  if (!authChecked) {
    return <div className="main-container">Loading Broadsheet…</div>;
  }

  if (!user) {
    return <AuthView inviteToken={inviteToken} onAuthenticated={setUser} />;
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-dot" />
            Broadsheet
          </div>

          <nav className="nav-tabs" aria-label="Primary">
            <button
              className={`nav-tab ${tab === "today" ? "active" : ""}`}
              onClick={() => setTab("today")}
            >
              <Sparkles size={15} /> Today
            </button>
            <button
              className={`nav-tab ${tab === "topics" ? "active" : ""}`}
              onClick={() => setTab("topics")}
            >
              <Compass size={15} /> Topics
            </button>
            <button
              className={`nav-tab ${tab === "channels" ? "active" : ""}`}
              onClick={() => {
                setSelectedChannel(null);
                setTab("channels");
              }}
            >
              <Newspaper size={15} /> Channels
            </button>
            <button
              className={`nav-tab ${tab === "chronological" ? "active" : ""}`}
              onClick={() => setTab("chronological")}
            >
              <Clock size={15} /> Chronological
            </button>
          </nav>

          <div className="topbar-actions">
            <form className="search-box" onSubmit={handleSearch}>
              <Search size={14} color="#5c5b57" />
              <input
                placeholder="Search stories…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </form>
            <button className="btn btn-primary" onClick={() => setShowAddFeed(true)}>
              <Plus size={15} /> Add Feed
            </button>
            <button
              className="btn"
              title="Interest Profile"
              onClick={() => setTab("profile")}
            >
              <User size={15} />
            </button>
            <button className="btn" title="Sign out" onClick={handleLogout}>
              <LogOut size={15} />
            </button>
          </div>
        </div>
      </header>

      <main className="main-container">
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

            {todayBlocks.length === 0 ? (
              <div className="empty-state">
                <h3>Your Today edition is empty</h3>
                <p>Add an RSS feed or a Playwright-shimmed website to start curating stories.</p>
                <button className="btn btn-primary" onClick={() => setShowAddFeed(true)}>
                  <Plus size={15} /> Add Your First Feed
                </button>
              </div>
            ) : (
              <div className="magazine-stack">
                {todayBlocks.map((block, idx) => (
                  <MagazineBlockView
                    key={`${block.block_type}-${idx}`}
                    block={block}
                    onOpen={handleOpenArticle}
                    onOpenId={(id) => setOpenArticleId(id)}
                    onFeedback={handleFeedback}
                    onBookmark={handleBookmark}
                  />
                ))}
              </div>
            )}
          </>
        )}

        {tab === "topics" && (
          <>
            <div className="section-header">
              <h1 className="section-title">Topics</h1>
              <span className="section-subtitle">AI-classified editorial topics</span>
            </div>
            <div className="chip-row">
              {topics.map((t) => (
                <button
                  key={t.topic}
                  className={`chip ${selectedTopic === t.topic ? "active" : ""}`}
                  onClick={() => setSelectedTopic(t.topic)}
                >
                  {t.topic} ({t.unread_count})
                </button>
              ))}
            </div>
            {topicArticles.length === 0 ? (
              <div className="empty-state">
                No topics classified yet. Articles are tagged automatically once ingested.
              </div>
            ) : (
              <div className="compact-list">
                {topicArticles.map((a) => (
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

        {tab === "channels" && !selectedChannel && (
          <>
            <div className="section-header">
              <h1 className="section-title">Channels</h1>
              <button className="btn btn-primary" onClick={() => setShowAddFeed(true)}>
                <Plus size={15} /> Add Feed
              </button>
            </div>
            {feeds.length === 0 ? (
              <div className="empty-state">No subscribed channels yet.</div>
            ) : (
              <div className="channels-grid">
                {feeds.map((f) => (
                  <div key={f.feed_id} className="channel-card">
                    <div
                      className="channel-banner"
                      style={{ background: f.brand_color_hex || "#1E293B", cursor: "pointer" }}
                      onClick={() => setSelectedChannel(f)}
                    >
                      <PublisherMark
                        title={f.custom_title || f.title}
                        logoUrl={f.logo_url}
                        logoFormat={f.logo_format}
                        onDark
                      />
                      <span className="badge badge-dark">{f.unread_count}</span>
                    </div>
                    <div className="channel-body">
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <span className="badge">{f.status}</span>
                        {f.shim_id && <span className="badge">shim:{f.shim_id}</span>}
                        {f.folder && <span className="badge">{f.folder}</span>}
                      </div>
                      {f.description && (
                        <p style={{ fontSize: "0.82rem", color: "var(--text-muted)", margin: 0 }}>
                          {f.description.slice(0, 110)}
                        </p>
                      )}
                      <div className="channel-actions">
                        <button
                          className="btn"
                          onClick={async () => {
                            await api.pollFeed(f.feed_id);
                            loadCurrentView().catch(() => {});
                          }}
                        >
                          <RefreshCw size={13} /> Poll
                        </button>
                        <button
                          className="btn"
                          onClick={async () => {
                            await api.updateFeed(f.feed_id, { is_muted: !f.is_muted });
                            loadCurrentView().catch(() => {});
                          }}
                        >
                          {f.is_muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                          {f.is_muted ? "Muted" : "Active"}
                        </button>
                        <button
                          className="btn"
                          onClick={async () => {
                            await api.deleteFeed(f.feed_id);
                            loadCurrentView().catch(() => {});
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {tab === "channels" && selectedChannel && (
          <>
            <div className="section-header">
              <h1 className="section-title">
                {selectedChannel.custom_title || selectedChannel.title}
              </h1>
              <button className="btn" onClick={() => setSelectedChannel(null)}>
                All Channels
              </button>
            </div>
            <div className="compact-list">
              {channelArticles.map((a) => (
                <CompactArticleRow
                  key={a.id}
                  article={a}
                  onOpen={handleOpenArticle}
                  onFeedback={handleFeedback}
                  onBookmark={handleBookmark}
                />
              ))}
            </div>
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
            {chronoArticles.length === 0 ? (
              <div className="empty-state">No articles found.</div>
            ) : (
              <div className="compact-list">
                {chronoArticles.map((a) => (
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

        {tab === "search" && (
          <>
            <div className="section-header">
              <h1 className="section-title">Search: &ldquo;{searchQuery}&rdquo;</h1>
              <span className="section-subtitle">Hybrid keyword + semantic search</span>
            </div>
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
          </>
        )}

        {tab === "profile" && <InterestProfile />}
      </main>

      {openArticleId && (
        <ReaderModal
          articleId={openArticleId}
          onClose={() => setOpenArticleId(null)}
          onOpenArticle={(id) => setOpenArticleId(id)}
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
