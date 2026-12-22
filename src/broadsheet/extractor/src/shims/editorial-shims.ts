import { createLinkListShim, createNextDataShim } from "./link-list-factory.js";
import type { SiteShim } from "./types.js";

export const EDITORIAL_SHIMS: SiteShim[] = [
  createLinkListShim({
    id: "hbr",
    name: "Harvard Business Review",
    matchDomains: ["hbr.org", "www.hbr.org"],
    author: "Harvard Business Review",
    fetchMode: "browser",
    linkPattern: /^\/20\d{2}\/(0[1-9]|1[0-2])\/[a-z0-9-]+/i,
    stripQueryParams: true,
    cleanTitle: (t) => t.replace(/^HBR Executive\s*/i, ""),
  }),

  createLinkListShim({
    id: "formula1",
    name: "Formula 1 Official",
    matchDomains: ["www.formula1.com", "formula1.com"],
    author: "Formula 1",
    fetchMode: "browser",
    linkPattern: /^\/en\/latest\/article\/[a-z0-9.-]+/i,
    stripQueryParams: true,
  }),

  createLinkListShim({
    id: "fiaformulae",
    name: "ABB FIA Formula E",
    matchDomains: ["www.fiaformulae.com", "fiaformulae.com"],
    author: "Formula E",
    fetchMode: "browser",
    linkPattern: /^\/en\/news\/[a-z0-9-]+\/[a-z0-9-]+/i,
    stripQueryParams: true,
  }),

  createLinkListShim({
    id: "mclaren-racing",
    name: "McLaren Racing",
    matchDomains: ["www.mclaren.com", "mclaren.com"],
    matchUrlPattern: /\/racing/i,
    author: "McLaren Racing",
    fetchMode: "browser",
    linkPattern: /^\/racing\/(formula-1|indycar|endurance|heritage|f1-academy|articles)\/20\d{2}\/[a-z0-9-]+/i,
    excludePattern: /\/(schedule|calendar|tickets|hospitality)\b/i,
    stripQueryParams: true,
    cleanTitle: (t) => t.replace(/arrow top right/gi, "").trim(),
  }),

  createLinkListShim({
    id: "brisbanebullets",
    name: "Brisbane Bullets (NBL)",
    matchDomains: ["www.brisbanebullets.com.au", "brisbanebullets.com.au"],
    author: "Brisbane Bullets",
    fetchMode: "browser",
    linkPattern: /^\/news\/[a-z0-9-]+/i,
    stripQueryParams: true,
    cleanTitle: (t) =>
      t.replace(/^\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s*/i, ""),
  }),

  createLinkListShim({
    id: "psg",
    name: "Paris Saint-Germain",
    matchDomains: ["www.psg.fr", "psg.fr"],
    author: "Paris Saint-Germain",
    fetchMode: "browser",
    linkPattern: /^\/en\/content\/[a-z0-9-]+/i,
    stripQueryParams: true,
    cleanTitle: (t) => t.replace(/\s*Read Now\s*$/i, ""),
  }),

  createLinkListShim({
    id: "premierleague",
    name: "Premier League",
    matchDomains: ["www.premierleague.com", "premierleague.com"],
    author: "Premier League",
    fetchMode: "browser",
    linkPattern: /^\/en\/news\/\d+\/[a-z0-9-]+/i,
    stripQueryParams: true,
    cleanTitle: (t) => t.replace(/(?:Quizzes|News|Features|Matchweek|Video)\s*$/i, "").trim(),
  }),

  createLinkListShim({
    id: "supercars",
    name: "Supercars Championship",
    matchDomains: ["www.supercars.com", "supercars.com"],
    author: "Supercars",
    fetchMode: "browser",
    linkPattern: /^\/news\/[a-z0-9-]+/i,
    stripQueryParams: true,
    minTitleLength: 10,
  }),

  createLinkListShim({
    id: "fifa-articles",
    name: "FIFA World Cup & Tournaments",
    matchDomains: ["www.fifa.com", "fifa.com"],
    author: "FIFA",
    fetchMode: "browser",
    linkPattern: /^\/en\/articles\/[a-z0-9-]+/i,
    stripQueryParams: true,
  }),

  createNextDataShim({
    id: "nba-warriors",
    name: "Golden State Warriors",
    matchDomains: ["www.nba.com", "nba.com"],
    matchUrlPattern: /\/warriors/i,
    author: "Golden State Warriors",
    fetchMode: "http",
    resolveListUrl: () => "https://www.nba.com/warriors/news",
    urlPattern: /\/warriors\/news\/[a-z0-9-]+/i,
  }),

  createLinkListShim({
    id: "arsenal",
    name: "Arsenal FC",
    matchDomains: ["www.arsenal.com", "arsenal.com"],
    author: "Arsenal FC",
    fetchMode: "http",
    resolveListUrl: () => "https://www.arsenal.com/news",
    linkPattern: /^\/news\/[a-z0-9-]+-[a-zA-Z0-9]{8,}$/,
    excludePattern: /\/news\/(all|men|women|academy|club)\b/i,
    stripQueryParams: true,
  }),

  createLinkListShim({
    id: "gearpatrol",
    name: "Gear Patrol",
    matchDomains: ["www.gearpatrol.com", "gearpatrol.com"],
    author: "Gear Patrol",
    fetchMode: "browser",
    linkPattern:
      /^\/(?:watches|audio|tech|cars|motorcycles|outdoors|briefings|style|home|food|drinks|fitness|deals|gift-guides|travel|culture)\/(?:[a-z0-9-]+\/)?[a-z0-9]+-[a-z0-9-]+/i,
    excludePattern: /\/(?:search|author|tag|about|best-deals|a\d+)\b/i,
    stripQueryParams: true,
    minTitleLength: 18,
  }),
];
