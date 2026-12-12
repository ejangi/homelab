// Analyzes Loki query_range streams for Orbi WAN firewall drops (IPv4 & IPv6)
// and router admin authentication logs, returning deduplicatable Matrix alerts.
const cfg = $('Alert config').first().json;
const incoming = $input.first().json;
const isPreview = incoming.preview === true;

const wanResult = isPreview
  ? { data: { result: incoming.wan_streams || [] } }
  : $('Query Loki WAN firewall (15m)').first().json;
const authResult = isPreview
  ? { data: { result: incoming.auth_streams || [] } }
  : incoming;

const ignoredUdpSpts = new Set(cfg.ignored_udp_source_ports || [443, 53, 123, 3478, 3480, 19302]);
const defaultIgnoredWanPackets = [
  {
    device: 'orbi-rbr20',
    chain: 'ORBI_WAN_INPUT',
    src: '35.189.18.33',
    proto: 'UDP',
    spt: 51820,
    dpt: 51820,
  },
  {
    device: 'orbi-rbr20',
    chain: 'ORBI_WAN_INPUT',
    proto: 'UDP',
    spt: 41641,
    dpt_min: 1024,
  },
  {
    device: 'orbi-rbr20',
    chain: 'ORBI_WAN_INPUT',
    src: '100.104.18.165',
    proto: 'UDP',
    dpt_min: 1024,
  },
];
const ignoredWanPackets = (Array.isArray(cfg.ignored_wan_packets) ? cfg.ignored_wan_packets : defaultIgnoredWanPackets)
  .filter((rule) => rule && typeof rule === 'object');
const servicePortMax = Number(cfg.service_port_max ?? 10000);
const wanForwardMinPackets = Number(cfg.wan_forward_min_packets ?? 1);
const portScanMinDistinctPorts = Number(cfg.port_scan_min_distinct_ports ?? 3);
const serviceProbeMinPackets = Number(cfg.service_probe_min_packets ?? 2);
const burstMinPackets = Number(cfg.burst_min_packets ?? 25);
const wanCooldownMinutes = Number(cfg.wan_cooldown_minutes ?? 60);
const authCooldownMinutes = Number(cfg.auth_cooldown_minutes ?? 15);
const envHost = (typeof $env !== 'undefined' && $env?.N8N_HOST) || (typeof process !== 'undefined' && process.env?.N8N_HOST) || '';
const grafanaUrl = String(cfg.grafana_url || (envHost ? `https://${envHost}/logs/d/orbi-logs` : '/logs/d/orbi-logs'));

function esc(s) {
  return String(s).replace(/([\\`*_{}[\]<>|])/g, '\\$1');
}

function fmtBrisbane(ms) {
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Brisbane',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(ms));
}

function fnv1a(str) {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash = Math.imul(hash ^ str.charCodeAt(i), 16777619);
  }
  return (hash >>> 0).toString(36);
}

function parseTimestampMs(line, lokiTsNs) {
  const mSent = line.match(/\bsent=(\S+)/);
  if (mSent) {
    const parsed = Date.parse(mSent[1]);
    if (!Number.isNaN(parsed)) return parsed;
  }
  const ns = Number(lokiTsNs);
  if (Number.isFinite(ns) && ns > 0) return Math.floor(ns / 1e6);
  return Date.now();
}

function extractRaw(line) {
  const idx = line.indexOf('raw=');
  return idx >= 0 ? line.slice(idx + 4) : line;
}

function flattenStreams(lokiPayload) {
  const out = [];
  const streams = lokiPayload?.data?.result || [];
  for (const s of streams) {
    const labels = s.stream || {};
    for (const [tsNs, line] of (s.values || [])) {
      out.push({
        tsMs: parseTimestampMs(line, tsNs),
        device: labels.device || labels.host || 'orbi-rbr20',
        line,
        raw: extractRaw(line),
      });
    }
  }
  out.sort((a, b) => a.tsMs - b.tsMs);
  return out;
}

function isIgnoredWanPacket(pkt) {
  const device = String(pkt.device || '').trim().toLowerCase();
  return ignoredWanPackets.some((rule) => {
    let checked = false;
    if (rule.device !== undefined && rule.device !== null && String(rule.device).trim() !== '') {
      checked = true;
      if (device !== String(rule.device).trim().toLowerCase()) return false;
    }
    if (rule.chain !== undefined && rule.chain !== null && String(rule.chain).trim() !== '') {
      checked = true;
      if (pkt.chain !== String(rule.chain).trim().toUpperCase()) return false;
    }
    if (rule.src !== undefined && rule.src !== null && String(rule.src).trim() !== '') {
      checked = true;
      if (pkt.src !== String(rule.src).trim().toLowerCase()) return false;
    }
    if (rule.dst !== undefined && rule.dst !== null && String(rule.dst).trim() !== '') {
      checked = true;
      if (pkt.dst !== String(rule.dst).trim().toLowerCase()) return false;
    }
    if (rule.proto !== undefined && rule.proto !== null && String(rule.proto).trim() !== '') {
      checked = true;
      if (pkt.proto !== String(rule.proto).trim().toUpperCase()) return false;
    }
    if (rule.spt !== undefined && rule.spt !== null && String(rule.spt).trim() !== '') {
      checked = true;
      const expectedSpt = Number(rule.spt);
      if (pkt.spt === null || !Number.isFinite(expectedSpt) || pkt.spt !== expectedSpt) return false;
    }
    if (rule.dpt !== undefined && rule.dpt !== null && String(rule.dpt).trim() !== '') {
      checked = true;
      const expectedDpt = Number(rule.dpt);
      if (pkt.dpt === null || !Number.isFinite(expectedDpt) || pkt.dpt !== expectedDpt) return false;
    }
    if (rule.dpt_min !== undefined && rule.dpt_min !== null && String(rule.dpt_min).trim() !== '') {
      checked = true;
      const minDpt = Number(rule.dpt_min);
      if (pkt.dpt === null || !Number.isFinite(minDpt) || pkt.dpt < minDpt) return false;
    }
    if (rule.dpt_max !== undefined && rule.dpt_max !== null && String(rule.dpt_max).trim() !== '') {
      checked = true;
      const maxDpt = Number(rule.dpt_max);
      if (pkt.dpt === null || !Number.isFinite(maxDpt) || pkt.dpt > maxDpt) return false;
    }
    return checked;
  });
}

function parseWanPacket(entry) {
  const raw = entry.raw;
  const mChain = raw.match(/\b(ORBI_WAN_INPUT|ORBI_WAN_FORWARD)\b/);
  if (!mChain) return null;
  const chain = mChain[1];
  const mIn = raw.match(/\bIN=(\S+)/);
  const mSrc = raw.match(/\bSRC=(\S+)/);
  const mDst = raw.match(/\bDST=(\S+)/);
  const mProto = raw.match(/\bPROTO=(\S+)/);
  if (!mSrc || !mProto) return null;

  const src = mSrc[1].toLowerCase();
  const dst = mDst ? mDst[1].toLowerCase() : 'unknown';
  const iface = mIn ? mIn[1] : 'wan';
  const proto = mProto[1].toUpperCase();
  const mSpt = raw.match(/\bSPT=(\d+)/);
  const mDpt = raw.match(/\bDPT=(\d+)/);
  const spt = mSpt ? Number(mSpt[1]) : null;
  const dpt = mDpt ? Number(mDpt[1]) : null;
  const isIpv6 = src.includes(':') || dst.includes(':');

  if (isIgnoredWanPacket({ device: entry.device, chain, src, dst, proto, spt, dpt })) {
    return null;
  }

  // Filter benign stale/out-of-state packets so only unsolicited probes count.
  if (proto === 'TCP') {
    const afterProto = raw.slice(raw.indexOf('PROTO=TCP'));
    const hasSyn = /\bSYN\b/.test(afterProto);
    const hasAck = /\bACK\b/.test(afterProto);
    const hasRst = /\bRST\b/.test(afterProto);
    const hasFin = /\bFIN\b/.test(afterProto);
    if (!hasSyn || hasAck || hasRst || hasFin) return null;
  } else if (proto === 'UDP') {
    if (spt !== null && ignoredUdpSpts.has(spt) && (dpt === null || dpt >= servicePortMax)) {
      return null;
    }
  } else if (proto === 'ICMP' || proto === 'ICMPV6' || proto === '58') {
    // Routine ICMP/ICMPv6 is excluded unless it becomes a high-volume burst.
    return {
      ...entry,
      chain,
      iface,
      src,
      dst,
      proto,
      spt,
      dpt,
      isIpv6,
      isServicePort: false,
      isBareSyn: false,
      isIcmp: true,
    };
  }

  return {
    ...entry,
    chain,
    iface,
    src,
    dst,
    proto,
    spt,
    dpt,
    isIpv6,
    isServicePort: dpt !== null && dpt < servicePortMax,
    isBareSyn: proto === 'TCP',
    isIcmp: false,
  };
}

function formatPortList(portsSet, maxShown = 8) {
  const sorted = [...portsSet].sort((a, b) => a - b);
  if (sorted.length === 0) return 'none';
  if (sorted.length <= maxShown) return sorted.join(', ');
  return `${sorted.slice(0, maxShown).join(', ')} (+${sorted.length - maxShown} more)`;
}

const alerts = [];
const nowIso = new Date().toISOString();

// 1. Analyze WAN firewall drops (grouped by chain + source IP)
const wanEntries = flattenStreams(wanResult);
const byChainAndSrc = new Map();

for (const entry of wanEntries) {
  const pkt = parseWanPacket(entry);
  if (!pkt) continue;
  const groupKey = `${pkt.chain}|${pkt.src}`;
  if (!byChainAndSrc.has(groupKey)) {
    byChainAndSrc.set(groupKey, {
      chain: pkt.chain,
      src: pkt.src,
      device: pkt.device,
      isIpv6: pkt.isIpv6,
      ifaces: new Set(),
      dsts: new Set(),
      protos: new Set(),
      allPorts: new Set(),
      servicePorts: new Set(),
      totalPackets: 0,
      nonIcmpPackets: 0,
      servicePortPackets: 0,
      bareSynPackets: 0,
      firstSeenMs: pkt.tsMs,
      lastSeenMs: pkt.tsMs,
    });
  }
  const g = byChainAndSrc.get(groupKey);
  g.ifaces.add(pkt.iface);
  g.dsts.add(pkt.dst);
  g.protos.add(pkt.proto);
  g.totalPackets += 1;
  if (!pkt.isIcmp) g.nonIcmpPackets += 1;
  if (pkt.dpt !== null) g.allPorts.add(pkt.dpt);
  if (pkt.isServicePort) {
    g.servicePortPackets += 1;
    g.servicePorts.add(pkt.dpt);
  }
  if (pkt.isBareSyn) g.bareSynPackets += 1;
  if (pkt.tsMs < g.firstSeenMs) g.firstSeenMs = pkt.tsMs;
  if (pkt.tsMs > g.lastSeenMs) g.lastSeenMs = pkt.tsMs;
}

for (const g of byChainAndSrc.values()) {
  let category = null;
  let title = '';
  let reason = '';

  if (g.chain === 'ORBI_WAN_FORWARD') {
    const triggersForward =
      (g.bareSynPackets >= wanForwardMinPackets) ||
      (g.servicePortPackets >= wanForwardMinPackets) ||
      (g.allPorts.size >= portScanMinDistinctPorts) ||
      (g.nonIcmpPackets >= burstMinPackets);
    if (triggersForward) {
      category = 'wan_forward';
      title = 'WAN forward probe blocked';
      reason = `Unsolicited ${g.isIpv6 ? 'IPv6' : 'IPv4'} traffic targeting a LAN destination`;
    }
  } else {
    // ORBI_WAN_INPUT: prioritize the single most specific signal per source IP.
    if (g.allPorts.size >= portScanMinDistinctPorts) {
      category = 'wan_port_scan';
      title = 'WAN port scan blocked';
      reason = `${g.allPorts.size} distinct destination ports probed`;
    } else if (g.servicePortPackets >= serviceProbeMinPackets) {
      category = 'wan_service_probe';
      title = 'WAN service probe blocked';
      reason = `${g.servicePortPackets} unsolicited packet(s) to service port(s) (< ${servicePortMax})`;
    } else if (g.totalPackets >= burstMinPackets) {
      category = 'wan_burst';
      title = 'WAN traffic burst blocked';
      reason = `${g.totalPackets} unsolicited WAN packets from one source`;
    }
  }

  if (!category) continue;

  const bucket = Math.floor(g.lastSeenMs / (wanCooldownMinutes * 60 * 1000));
  const baseKey = `${category}:${g.src}:${bucket}`;
  const alertKey = isPreview ? `preview:${baseKey}:${Date.now()}` : baseKey;
  const prefix = isPreview ? '[Preview] ' : '';
  const dstList = [...g.dsts].slice(0, 3).join(', ') + (g.dsts.size > 3 ? ` (+${g.dsts.size - 3} more)` : '');
  const summary = `${reason} from ${g.src} (${[...g.protos].join('/')}, ports: ${formatPortList(g.allPorts)})`;

  const lines = [
    `\u{1F6E1}\uFE0F **${prefix}${title} (${esc(g.device)})**`,
    '',
    `- **Reason:** ${esc(reason)}`,
    `- **Source IP:** \`${esc(g.src)}\` (${g.isIpv6 ? 'IPv6' : 'IPv4'})`,
    `- **Destination:** \`${esc(dstList)}\` via \`${esc([...g.ifaces].join(', '))}\` (\`${g.chain}\`)`,
    `- **Protocol / Ports:** ${esc([...g.protos].join(', '))} \u00B7 DPT: \`${esc(formatPortList(g.allPorts))}\``,
    `- **Packets:** ${g.totalPackets}${g.bareSynPackets ? ` (${g.bareSynPackets} TCP SYN)` : ''}`,
    `- **Window (Brisbane):** ${fmtBrisbane(g.firstSeenMs)}${g.lastSeenMs > g.firstSeenMs ? ` \u2013 ${fmtBrisbane(g.lastSeenMs)}` : ''}`,
    '',
    `[Open Orbi logs in Grafana](${grafanaUrl})`,
  ];

  alerts.push({
    json: {
      alert_key: alertKey,
      category,
      source_ip: g.src,
      device: g.device,
      event_count: g.totalPackets,
      summary,
      first_seen_at: new Date(g.firstSeenMs).toISOString(),
      last_seen_at: new Date(g.lastSeenMs).toISOString(),
      notified_at: nowIso,
      matrix_request_id: `orbi-wan-${fnv1a(alertKey)}`,
      is_preview: isPreview,
      message: lines.join('\n'),
    },
  });
}

// 2. Analyze router admin/SSH authentication logs (excluding hostapd Wi-Fi)
const alertOnLanAuthSuccess = cfg.alert_on_lan_auth_success === true;
const trustedLanPrefixes = (cfg.trusted_lan_prefixes || ['10.0.0.', '127.', '::1', 'fe80:', 'fc', 'fd']).map((p) => String(p).toLowerCase());

function extractAuthSourceIp(raw) {
  const mAngleV6 = raw.match(/\bfrom\s+<\[?([0-9a-fA-F:]*:[0-9a-fA-F:]+)\]?(?::\d+)?>/);
  if (mAngleV6) return mAngleV6[1].toLowerCase();
  const mAngleV4 = raw.match(/\bfrom\s+<(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?>/);
  if (mAngleV4) return mAngleV4[1];
  const mBracketV6 = raw.match(/\bfrom\s+\[([0-9a-fA-F:]+)\](?::\d+)?/);
  if (mBracketV6) return mBracketV6[1].toLowerCase();
  const mV4 = raw.match(/\bfrom\s+(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?\b/);
  if (mV4) return mV4[1];
  const mV6 = raw.match(/\bfrom\s+([0-9a-fA-F:]*:[0-9a-fA-F:]+)\b/);
  if (mV6) return mV6[1].toLowerCase();
  return 'local/unknown';
}

function isTrustedLanIp(ip) {
  const lower = String(ip || '').toLowerCase();
  return trustedLanPrefixes.some((p) => lower.startsWith(p));
}

function isAuthFailure(raw) {
  return /\b(bad password|failed login|login failed|nonexistent user|invalid user|authentication fail|auth fail|denied|rejected|maximum auth)\b/i.test(raw);
}

function isInformationalDropbearNoise(raw) {
  return /\bdropbear\[\d+\]:\s+(Early exit:|Child connection from|Exit before auth from|Exit \()/i.test(raw);
}

const authEntries = flattenStreams(authResult).filter(
  (e) => !/\bhostapd:/.test(e.raw) && !/\bcrond\[\d+\]:/.test(e.raw) && !/\blogread\[\d+\]:/.test(e.raw)
);

const authGroups = new Map();
for (const entry of authEntries) {
  const srcIp = extractAuthSourceIp(entry.raw);
  const failed = isAuthFailure(entry.raw);
  const fromLan = isTrustedLanIp(srcIp);

  // Skip routine LAN logins and benign Dropbear lifecycle noise unless they are
  // failed auth attempts or originate from an external (non-LAN) IP.
  if (!failed) {
    if (srcIp === 'local/unknown' && isInformationalDropbearNoise(entry.raw)) continue;
    if (fromLan && !alertOnLanAuthSuccess) continue;
  }

  const groupKey = `${entry.device}|${srcIp}`;
  if (!authGroups.has(groupKey)) {
    authGroups.set(groupKey, {
      device: entry.device,
      src: srcIp,
      events: [],
      firstSeenMs: entry.tsMs,
      lastSeenMs: entry.tsMs,
    });
  }
  const g = authGroups.get(groupKey);
  g.events.push(entry.raw);
  if (entry.tsMs < g.firstSeenMs) g.firstSeenMs = entry.tsMs;
  if (entry.tsMs > g.lastSeenMs) g.lastSeenMs = entry.tsMs;
}

for (const g of authGroups.values()) {
  const bucket = Math.floor(g.lastSeenMs / (authCooldownMinutes * 60 * 1000));
  const baseKey = `router_auth:${g.device}:${g.src}:${bucket}`;
  const alertKey = isPreview ? `preview:${baseKey}:${Date.now()}` : baseKey;
  const prefix = isPreview ? '[Preview] ' : '';
  const sampleLines = g.events
    .slice(0, 3)
    .map((line) => line.replace(/^<\d+>\w+\s+\d+\s+\d+:\d+:\d+\s+\S+\s+/, '').slice(0, 180));
  const summary = `${g.events.length} router auth event(s) on ${g.device} from ${g.src}`;

  const lines = [
    `\u{1F510} **${prefix}Router authentication event (${esc(g.device)})**`,
    '',
    `- **Source:** \`${esc(g.src)}\``,
    `- **Events:** ${g.events.length}`,
    `- **Time (Brisbane):** ${fmtBrisbane(g.firstSeenMs)}${g.lastSeenMs > g.firstSeenMs ? ` \u2013 ${fmtBrisbane(g.lastSeenMs)}` : ''}`,
    '',
    ...sampleLines.map((s) => `> \`${s.replace(/`/g, "'")}\``),
    '',
    `[Open Orbi logs in Grafana](${grafanaUrl})`,
  ];

  alerts.push({
    json: {
      alert_key: alertKey,
      category: 'router_auth',
      source_ip: g.src,
      device: g.device,
      event_count: g.events.length,
      summary,
      first_seen_at: new Date(g.firstSeenMs).toISOString(),
      last_seen_at: new Date(g.lastSeenMs).toISOString(),
      notified_at: nowIso,
      matrix_request_id: `orbi-wan-${fnv1a(alertKey)}`,
      is_preview: isPreview,
      message: lines.join('\n'),
    },
  });
}

return alerts;
