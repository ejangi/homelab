const { strict: assert } = require('node:assert');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const source = readFileSync('src/orbi-wan-alerts/analyze-wan-logs.js', 'utf8');

const defaultConfig = {
  ignored_udp_source_ports: [443, 53, 123, 3478, 3480, 19302],
  service_port_max: 10000,
  wan_forward_min_packets: 1,
  port_scan_min_distinct_ports: 3,
  service_probe_min_packets: 2,
  burst_min_packets: 25,
  wan_cooldown_minutes: 60,
  auth_cooldown_minutes: 15,
  grafana_url: 'https://example.ts.net/logs/d/orbi-logs',
};

function makeStream(device, lines) {
  return {
    stream: { job: 'orbi', device, host: device },
    values: lines.map((line, i) => [String(1795220000000000000 + i * 1000000000), line]),
  };
}

function runAnalyzer({ wanStreams = [], authStreams = [], config = defaultConfig, preview = false, env = {} }) {
  const wanPayload = { data: { result: wanStreams } };
  const authPayload = { data: { result: authStreams } };
  const inputFirst = preview
    ? { json: { preview: true, wan_streams: wanStreams, auth_streams: authStreams } }
    : { json: authPayload };

  return vm.runInNewContext(`(function(){\n${source}\n})()`, {
    $env: env,
    $input: { first: () => inputFirst },
    $: (name) => {
      if (name === 'Alert config') return { first: () => ({ json: config }) };
      if (name === 'Query Loki WAN firewall (15m)') return { first: () => ({ json: wanPayload }) };
      throw new Error(`Unexpected node lookup: ${name}`);
    },
  });
}

// 1. Benign stale TCP/UDP + CGNAT P2P + hostapd auth noise -> 0 alerts
{
  const benignWan = [
    'received=2026-11-21T10:00:01+10:00 sent=2026-11-21T10:00:01+10:00 raw=<4>Nov 21 10:00:01 orbi-rbr20 kernel: [1] ORBI_WAN_INPUT IN=wan OUT= SRC=157.240.8.18 DST=100.82.89.132 PROTO=UDP SPT=443 DPT=54282 LEN=56',
    'received=2026-11-21T10:00:02+10:00 sent=2026-11-21T10:00:02+10:00 raw=<4>Nov 21 10:00:02 orbi-rbr20 kernel: [2] ORBI_WAN_INPUT IN=wan OUT= SRC=192.178.226.108 DST=100.82.89.132 PROTO=TCP SPT=993 DPT=45368 RST URGP=0',
    'received=2026-11-21T10:00:03+10:00 sent=2026-11-21T10:00:03+10:00 raw=<4>Nov 21 10:00:03 orbi-rbr20 kernel: [3] ORBI_WAN_INPUT IN=wan OUT= SRC=184.196.19.84 DST=100.82.89.132 PROTO=TCP SPT=443 DPT=53045 ACK PSH FIN URGP=0',
    'received=2026-11-21T10:00:04+10:00 sent=2026-11-21T10:00:04+10:00 raw=<4>Nov 21 10:00:04 orbi-rbr20 kernel: [4] ORBI_WAN_INPUT IN=wan OUT= SRC=1.2.3.4 DST=100.82.89.132 PROTO=TCP SPT=443 DPT=53045 SYN ACK URGP=0',
    // Single-port 15-packet CGNAT P2P/FaceTime tail
    ...Array.from({ length: 15 }, (_, i) =>
      `received=2026-11-21T10:01:${String(i).padStart(2, '0')}+10:00 sent=2026-11-21T10:01:${String(i).padStart(2, '0')}+10:00 raw=<4>Nov 21 10:01:${String(i).padStart(2, '0')} orbi-rbr20 kernel: [5] ORBI_WAN_INPUT IN=wan OUT= SRC=100.104.166.181 DST=100.82.89.132 PROTO=UDP SPT=40470 DPT=52616 LEN=112`
    ),
    // Single stray background SYN on IPv6 (below 2-packet service probe threshold)
    'received=2026-11-21T10:02:00+10:00 sent=2026-11-21T10:02:00+10:00 raw=<4>Nov 21 10:02:00 orbi-rbr20 kernel: [6] ORBI_WAN_INPUT IN=wan6 OUT= SRC=2001:db8::99 DST=2001:8004:4562:48c0::1 PROTO=TCP SPT=41111 DPT=22 SYN URGP=0',
  ];
  const benignAuth = [
    'received=2026-11-21T10:02:10+10:00 sent=2026-11-21T10:02:10+10:00 raw=<29>Nov 21 10:02:10 orbi-rbs20 hostapd: phy0-ap0: STA d2:86:ea:9b:8e:fe IEEE 802.11: did not acknowledge authentication response',
    'received=2026-11-21T10:02:11+10:00 sent=2026-11-21T10:02:11+10:00 raw=<30>Nov 21 10:02:11 orbi-rbr20 dispatcher.uc: luci: accepted login on / for root from 10.0.0.13',
    'received=2026-11-21T10:02:12+10:00 sent=2026-11-21T10:02:12+10:00 raw=<30>Nov 21 10:02:12 orbi-rbr20 dropbear[1806]: Child connection from 10.0.0.25:51420',
    'received=2026-11-21T10:02:13+10:00 sent=2026-11-21T10:02:13+10:00 raw=<30>Nov 21 10:02:13 orbi-rbr20 dropbear[1806]: Exit before auth from <10.0.0.25:51420>: Exited normally',
    'received=2026-11-21T10:02:14+10:00 sent=2026-11-21T10:02:14+10:00 raw=<30>Nov 21 10:02:14 orbi-rbr20 dropbear[1653]: Early exit: Failed socket address: Socket not connected',
  ];
  const out = runAnalyzer({
    wanStreams: [makeStream('orbi-rbr20', benignWan)],
    authStreams: [makeStream('orbi-rbs20', benignAuth)],
  });
  assert.equal(out.length, 0, `Expected 0 alerts for benign traffic, got ${JSON.stringify(out)}`);
}

// 2. IPv6 service probe (2+ SYNs to port 22) -> 1 wan_service_probe alert
{
  const lines = [
    'received=2026-11-21T10:10:01+10:00 sent=2026-11-21T10:10:01+10:00 raw=<4>Nov 21 10:10:01 orbi-rbr20 kernel: [10] ORBI_WAN_INPUT IN=wan6 OUT= SRC=2001:db8:dead::1 DST=2001:8004:4562:48c0::1 PROTO=TCP SPT=51001 DPT=22 SYN URGP=0',
    'received=2026-11-21T10:10:04+10:00 sent=2026-11-21T10:10:04+10:00 raw=<4>Nov 21 10:10:04 orbi-rbr20 kernel: [11] ORBI_WAN_INPUT IN=wan6 OUT= SRC=2001:db8:dead::1 DST=2001:8004:4562:48c0::1 PROTO=TCP SPT=51002 DPT=22 SYN URGP=0',
  ];
  const out = runAnalyzer({ wanStreams: [makeStream('orbi-rbr20', lines)] });
  assert.equal(out.length, 1);
  assert.equal(out[0].json.category, 'wan_service_probe');
  assert.equal(out[0].json.source_ip, '2001:db8:dead::1');
  assert.match(out[0].json.message, /IPv6/);
  assert.match(out[0].json.message, /DPT: `22`/);
  assert.match(out[0].json.message, /GMT\+10|AEST/);
}

// 3. Port scan (3+ distinct ports from one IP) -> single consolidated wan_port_scan alert
{
  const lines = [22, 80, 443, 8080].map((dpt, i) =>
    `received=2026-11-21T10:15:0${i}+10:00 sent=2026-11-21T10:15:0${i}+10:00 raw=<4>Nov 21 10:15:0${i} orbi-rbr20 kernel: [20] ORBI_WAN_INPUT IN=wan OUT= SRC=198.51.100.42 DST=100.82.89.132 PROTO=TCP SPT=4000${i} DPT=${dpt} SYN URGP=0`
  );
  const out = runAnalyzer({ wanStreams: [makeStream('orbi-rbr20', lines)] });
  assert.equal(out.length, 1);
  assert.equal(out[0].json.category, 'wan_port_scan');
  assert.equal(out[0].json.event_count, 4);
  assert.match(out[0].json.message, /22, 80, 443, 8080/);
}

// 4. ORBI_WAN_FORWARD (even 1 bare SYN targeting a LAN IPv6 device) -> wan_forward alert
{
  const lines = [
    'received=2026-11-21T10:20:00+10:00 sent=2026-11-21T10:20:00+10:00 raw=<4>Nov 21 10:20:00 orbi-rbr20 kernel: [30] ORBI_WAN_FORWARD IN=wan6 OUT=br-lan SRC=2001:db8:bad::7 DST=2001:8004:4562:48c0:4010:8496:4f81:7c25 PROTO=TCP SPT=54321 DPT=445 SYN URGP=0',
  ];
  const out = runAnalyzer({ wanStreams: [makeStream('orbi-rbr20', lines)] });
  assert.equal(out.length, 1);
  assert.equal(out[0].json.category, 'wan_forward');
  assert.match(out[0].json.message, /ORBI_WAN_FORWARD/);
}

// 5. High-volume UDP burst to ephemeral port (25+ packets) -> wan_burst alert
{
  const lines = Array.from({ length: 26 }, (_, i) =>
    `received=2026-11-21T10:25:${String(i).padStart(2, '0')}+10:00 sent=2026-11-21T10:25:${String(i).padStart(2, '0')}+10:00 raw=<4>Nov 21 10:25:${String(i).padStart(2, '0')} orbi-rbr20 kernel: [40] ORBI_WAN_INPUT IN=wan OUT= SRC=203.0.113.77 DST=100.82.89.132 PROTO=UDP SPT=55555 DPT=51820 LEN=148`
  );
  const out = runAnalyzer({ wanStreams: [makeStream('orbi-rbr20', lines)] });
  assert.equal(out.length, 1);
  assert.equal(out[0].json.category, 'wan_burst');
  assert.equal(out[0].json.event_count, 26);
}

// 6. Router SSH/Dropbear auth event (external IPv4, bracketed IPv6, and LAN failed password) -> router_auth alerts
{
  const auth = [
    "received=2026-11-21T10:30:00+10:00 sent=2026-11-21T10:30:00+10:00 raw=<38>Nov 21 10:30:00 orbi-rbr20 dropbear[4210]: Bad password attempt for 'root' from 203.0.113.9:51234",
    "received=2026-11-21T10:30:05+10:00 sent=2026-11-21T10:30:05+10:00 raw=<38>Nov 21 10:30:05 orbi-rbr20 dropbear[4211]: Bad password attempt for 'root' from [2001:db8::7]:60123",
    "received=2026-11-21T10:30:08+10:00 sent=2026-11-21T10:30:08+10:00 raw=<38>Nov 21 10:30:08 orbi-rbr20 dropbear[4212]: Bad password attempt for 'root' from 10.0.0.99:44444",
  ];
  const out = runAnalyzer({ authStreams: [makeStream('orbi-rbr20', auth)] });
  assert.equal(out.length, 3);
  assert.equal(out[0].json.category, 'router_auth');
  assert.equal(out[0].json.source_ip, '203.0.113.9');
  assert.equal(out[1].json.source_ip, '2001:db8::7');
  assert.equal(out[2].json.source_ip, '10.0.0.99');
  assert.match(out[0].json.message, /Bad password attempt/);
}

// 7. Preview mode prefixes title and marks is_preview=true
{
  const lines = [22, 80, 443].map((dpt, i) =>
    `received=2026-11-21T10:40:0${i}+10:00 sent=2026-11-21T10:40:0${i}+10:00 raw=<4>Nov 21 10:40:0${i} orbi-rbr20 kernel: [50] ORBI_WAN_INPUT IN=wan6 OUT= SRC=2001:db8:cafe::1 DST=2001:8004:4562:48c0::1 PROTO=TCP SPT=4900${i} DPT=${dpt} SYN URGP=0`
  );
  const out = runAnalyzer({ wanStreams: [makeStream('orbi-rbr20', lines)], preview: true });
  assert.equal(out.length, 1);
  assert.equal(out[0].json.is_preview, true);
  assert.match(out[0].json.alert_key, /^preview:/);
  assert.match(out[0].json.message, /\[Preview\]/);
}

// 8. Grafana URL falls back to $env.N8N_HOST when omitted from config
{
  const { grafana_url, ...configWithoutUrl } = defaultConfig;
  const lines = [22, 80, 443].map((dpt, i) =>
    `received=2026-11-21T10:45:0${i}+10:00 sent=2026-11-21T10:45:0${i}+10:00 raw=<4>Nov 21 10:45:0${i} orbi-rbr20 kernel: [51] ORBI_WAN_INPUT IN=wan6 OUT= SRC=2001:db8:cafe::2 DST=2001:8004:4562:48c0::1 PROTO=TCP SPT=4910${i} DPT=${dpt} SYN URGP=0`
  );
  const out = runAnalyzer({
    wanStreams: [makeStream('orbi-rbr20', lines)],
    config: configWithoutUrl,
    env: { N8N_HOST: 'host.example.ts.net' },
  });
  assert.equal(out.length, 1);
  assert.match(out[0].json.message, /https:\/\/host\.example\.ts\.net\/logs\/d\/orbi-logs/);
}

console.log('All Orbi WAN security alert analyzer tests passed!');
