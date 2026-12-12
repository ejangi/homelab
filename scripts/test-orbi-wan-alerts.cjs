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

// 9. Benign orphaned work WireGuard retries (orbi-rbr20 ORBI_WAN_INPUT 35.189.18.33 UDP 51820->51820) are suppressed regardless of DST
{
  const makeWgBurst = ({
    chain = 'ORBI_WAN_INPUT',
    src = '35.189.18.33',
    dst = '100.82.89.132',
    proto = 'UDP',
    spt = 51820,
    dpt = 51820,
    extra = 'LEN=156',
    count = 75,
  } = {}) =>
    Array.from({ length: count }, (_, i) => {
      const mm = String(Math.floor(i / 60)).padStart(2, '0');
      const ss = String(i % 60).padStart(2, '0');
      return `received=2026-11-29T14:${mm}:${ss}+10:00 sent=2026-11-29T14:${mm}:${ss}+10:00 raw=<4>Nov 29 14:${mm}:${ss} orbi-rbr20 kernel: [43746] ${chain} IN=wan OUT= MAC=08:36:c9:12:25:15:ea:04:fe:e3:40:29:08:00 SRC=${src} DST=${dst} LEN=176 TOS=0x00 PREC=0x00 TTL=55 ID=43746 PROTO=${proto} SPT=${spt} DPT=${dpt} ${extra}`;
    });

  // Exact signature with original and rotated CGNAT WAN IPs -> 0 alerts
  assert.equal(
    runAnalyzer({ wanStreams: [makeStream('orbi-rbr20', makeWgBurst({ dst: '100.82.89.132' }))] }).length,
    0,
    'Expected orphaned work WireGuard retries on original DST to be suppressed'
  );
  assert.equal(
    runAnalyzer({ wanStreams: [makeStream('orbi-rbr20', makeWgBurst({ dst: '100.99.42.7' }))] }).length,
    0,
    'Expected orphaned work WireGuard retries on changed CGNAT DST to be suppressed'
  );

  // Explicit empty ignored_wan_packets disables the filter -> wan_burst alert fires
  const disabledOut = runAnalyzer({
    wanStreams: [makeStream('orbi-rbr20', makeWgBurst({ count: 30 }))],
    config: { ...defaultConfig, ignored_wan_packets: [] },
  });
  assert.equal(disabledOut.length, 1);
  assert.equal(disabledOut[0].json.category, 'wan_burst');

  // Empty/comment-only rule objects must not suppress alerts
  const emptyRuleOut = runAnalyzer({
    wanStreams: [makeStream('orbi-rbr20', makeWgBurst({ count: 30 }))],
    config: { ...defaultConfig, ignored_wan_packets: [{}, { comment: 'noop' }] },
  });
  assert.equal(emptyRuleOut.length, 1);
  assert.equal(emptyRuleOut[0].json.category, 'wan_burst');

  // Different source IP on UDP 51820->51820 must still alert
  const otherSrcOut = runAnalyzer({
    wanStreams: [makeStream('orbi-rbr20', makeWgBurst({ src: '203.0.113.77', count: 26 }))],
  });
  assert.equal(otherSrcOut.length, 1);
  assert.equal(otherSrcOut[0].json.category, 'wan_burst');

  // Same source IP on different SPT must still alert
  const otherSptOut = runAnalyzer({
    wanStreams: [makeStream('orbi-rbr20', makeWgBurst({ spt: 51821, count: 26 }))],
  });
  assert.equal(otherSptOut.length, 1);
  assert.equal(otherSptOut[0].json.category, 'wan_burst');

  // Same source IP on different DPT must still alert
  const otherDptOut = runAnalyzer({
    wanStreams: [makeStream('orbi-rbr20', makeWgBurst({ dpt: 51821, count: 26 }))],
  });
  assert.equal(otherDptOut.length, 1);
  assert.equal(otherDptOut[0].json.category, 'wan_burst');

  // Same source IP on TCP 51820->51820 SYN must still alert
  const tcpOut = runAnalyzer({
    wanStreams: [makeStream('orbi-rbr20', makeWgBurst({ proto: 'TCP', extra: 'SYN URGP=0', count: 26 }))],
  });
  assert.equal(tcpOut.length, 1);
  assert.equal(tcpOut[0].json.category, 'wan_burst');

  // Same source IP probing service port (e.g. TCP 22) alongside benign WireGuard retries must still alert
  const mixedOut = runAnalyzer({
    wanStreams: [
      makeStream('orbi-rbr20', [
        ...makeWgBurst({ count: 30 }),
        'received=2026-11-29T14:05:01+10:00 sent=2026-11-29T14:05:01+10:00 raw=<4>Nov 29 14:05:01 orbi-rbr20 kernel: [1] ORBI_WAN_INPUT IN=wan OUT= SRC=35.189.18.33 DST=100.82.89.132 PROTO=TCP SPT=40001 DPT=22 SYN URGP=0',
        'received=2026-11-29T14:05:02+10:00 sent=2026-11-29T14:05:02+10:00 raw=<4>Nov 29 14:05:02 orbi-rbr20 kernel: [2] ORBI_WAN_INPUT IN=wan OUT= SRC=35.189.18.33 DST=100.82.89.132 PROTO=TCP SPT=40002 DPT=22 SYN URGP=0',
      ]),
    ],
  });
  assert.equal(mixedOut.length, 1);
  assert.equal(mixedOut[0].json.category, 'wan_service_probe');
  assert.equal(mixedOut[0].json.event_count, 2);

  // Same signature on ORBI_WAN_FORWARD must still alert
  const forwardOut = runAnalyzer({
    wanStreams: [makeStream('orbi-rbr20', makeWgBurst({ chain: 'ORBI_WAN_FORWARD', count: 26 }))],
  });
  assert.equal(forwardOut.length, 1);
  assert.equal(forwardOut[0].json.category, 'wan_forward');

  // Same signature on a different device (orbi-rbs20) must still alert
  const otherDeviceOut = runAnalyzer({
    wanStreams: [makeStream('orbi-rbs20', makeWgBurst({ count: 26 }))],
  });
  assert.equal(otherDeviceOut.length, 1);
  assert.equal(otherDeviceOut[0].json.category, 'wan_burst');

  // Checked-in workflow JSON stays synchronized with analyze-wan-logs.js and Alert config
  const workflow = JSON.parse(readFileSync('src/orbi-wan-alerts/orbi-wan-security-alerts-workflow.json', 'utf8'));
  const analyzeNode = workflow.nodes.find((n) => n.name === 'Analyze WAN & auth events');
  assert.equal(analyzeNode.parameters.jsCode.trim(), source.trim());
  const configNode = workflow.nodes.find((n) => n.name === 'Alert config');
  const workflowConfig = vm.runInNewContext(`(function(){\n${configNode.parameters.jsCode}\n})()`, {
    $env: { N8N_HOST: 'example.ts.net' },
    $input: { first: () => ({ json: {} }) },
  })[0].json;
  assert.equal(
    runAnalyzer({ wanStreams: [makeStream('orbi-rbr20', makeWgBurst({ dst: '100.88.1.5' }))], config: workflowConfig }).length,
    0,
    'Expected workflow Alert config to suppress orphaned work WireGuard burst'
  );
  assert.equal(
    runAnalyzer({ wanStreams: [makeStream('orbi-rbr20', makeWgBurst({ src: '203.0.113.77', count: 26 }))], config: workflowConfig }).length,
    1,
    'Expected workflow Alert config to still alert on other UDP 51820 bursts'
  );

  // 10. Tailscale peer-to-peer NAT traversal / WireGuard packets hitting expired router NAT ports (1024+)
  const makeUdpLines = ({
    device = 'orbi-rbr20',
    chain = 'ORBI_WAN_INPUT',
    iface = 'wan',
    src = '100.104.18.165',
    dst = '100.82.89.132',
    proto = 'UDP',
    extra = 'LEN=132',
    pairs = [
      [41641, 53312],
      [41641, 1033],
      [41641, 1033],
      [41641, 1033],
      [41641, 1033],
    ],
  } = {}) =>
    makeStream(
      device,
      pairs.map(([spt, dpt], i) => {
        const ss = String(i).padStart(2, '0');
        return `received=2026-12-12T20:13:${ss}+10:00 sent=2026-12-12T20:13:${ss}+10:00 raw=<4>Dec 12 20:13:${ss} ${device} kernel: [426025] ${chain} IN=${iface} OUT= SRC=${src} DST=${dst} LEN=152 PROTO=${proto} SPT=${spt} DPT=${dpt} ${extra}`;
      })
    );

  // Exact recurring alert from laptop-nix (100.104.18.165, SPT=41641 -> DPT=1033, 53312) -> 0 alerts
  assert.equal(
    runAnalyzer({ wanStreams: [makeUdpLines()], config: workflowConfig }).length,
    0,
    'Expected recurring Tailscale SPT=41641 -> DPT=1033/53312 alert to be suppressed'
  );

  // Tailscale SPT=41641 -> unprivileged NAT port from any other IP (IPv4 or IPv6) -> 0 alerts
  assert.equal(
    runAnalyzer({
      wanStreams: [makeUdpLines({ src: '198.51.100.88', pairs: [[41641, 1027], [41641, 1028], [41641, 1032]] })],
      config: workflowConfig,
    }).length,
    0,
    'Expected Tailscale SPT=41641 to unprivileged NAT ports from any IPv4 source to be suppressed'
  );
  assert.equal(
    runAnalyzer({
      wanStreams: [makeUdpLines({ iface: 'wan6', src: '2001:db8:peer::1', dst: '2001:8004:4562:48c0::1', pairs: [[41641, 1033], [41641, 1033]] })],
      config: workflowConfig,
    }).length,
    0,
    'Expected Tailscale SPT=41641 to unprivileged NAT ports over IPv6 to be suppressed'
  );

  // NAT-remapped Tailscale UDP from laptop-nix/imogen holiday endpoint 100.104.18.165 (e.g. SPT=1033 -> DPT=1032) -> 0 alerts
  assert.equal(
    runAnalyzer({
      wanStreams: [
        makeUdpLines({
          src: '100.104.18.165',
          pairs: [
            [41641, 1032],
            [20948, 53312],
            [1033, 1032],
            [1033, 1032],
            [1033, 1032],
          ],
        }),
      ],
      config: workflowConfig,
    }).length,
    0,
    'Expected NAT-remapped UDP from 100.104.18.165 to unprivileged NAT ports to be suppressed'
  );

  // Safety: SPT=41641 probing privileged UDP port (< 1024, e.g. 53 or 1023) MUST still alert
  const privUdpOut = runAnalyzer({
    wanStreams: [makeUdpLines({ src: '198.51.100.88', pairs: [[41641, 53], [41641, 53]] })],
    config: workflowConfig,
  });
  assert.equal(privUdpOut.length, 1);
  assert.equal(privUdpOut[0].json.category, 'wan_service_probe');

  const boundaryUdpOut = runAnalyzer({
    wanStreams: [makeUdpLines({ src: '100.104.18.165', pairs: [[41641, 1023], [41641, 1023]] })],
    config: workflowConfig,
  });
  assert.equal(boundaryUdpOut.length, 1);
  assert.equal(boundaryUdpOut[0].json.category, 'wan_service_probe');

  // Safety: TCP SYN from SPT=41641 or from 100.104.18.165 MUST still alert
  const tsTcpOut = runAnalyzer({
    wanStreams: [makeUdpLines({ src: '100.104.18.165', proto: 'TCP', extra: 'SYN URGP=0', pairs: [[41641, 1033], [41641, 1033]] })],
    config: workflowConfig,
  });
  assert.equal(tsTcpOut.length, 1);
  assert.equal(tsTcpOut[0].json.category, 'wan_service_probe');

  // Safety: ORBI_WAN_FORWARD from SPT=41641 or 100.104.18.165 MUST still alert
  const tsForwardOut = runAnalyzer({
    wanStreams: [makeUdpLines({ chain: 'ORBI_WAN_FORWARD', pairs: [[41641, 1033]] })],
    config: workflowConfig,
  });
  assert.equal(tsForwardOut.length, 1);
  assert.equal(tsForwardOut[0].json.category, 'wan_forward');

  // Safety: other source IP sending non-41641 UDP to DPT=1032 MUST still alert
  const otherSrcLowUdpOut = runAnalyzer({
    wanStreams: [makeUdpLines({ src: '203.0.113.55', pairs: [[1033, 1032], [1033, 1032]] })],
    config: workflowConfig,
  });
  assert.equal(otherSrcLowUdpOut.length, 1);
  assert.equal(otherSrcLowUdpOut[0].json.category, 'wan_service_probe');

  // Safety: dpt_max bounds and invalid non-numeric dpt_min/dpt_max do not over-suppress
  assert.equal(
    runAnalyzer({
      wanStreams: [makeUdpLines({ src: '203.0.113.55', pairs: [[50000, 1032], [50000, 1032]] })],
      config: { ...defaultConfig, ignored_wan_packets: [{ proto: 'UDP', dpt_min: 1024, dpt_max: 1050 }] },
    }).length,
    0
  );
  assert.equal(
    runAnalyzer({
      wanStreams: [makeUdpLines({ src: '203.0.113.55', pairs: [[50000, 1051], [50000, 1051]] })],
      config: { ...defaultConfig, ignored_wan_packets: [{ proto: 'UDP', dpt_min: 1024, dpt_max: 1050 }] },
    }).length,
    1
  );
  assert.equal(
    runAnalyzer({
      wanStreams: [makeUdpLines({ src: '203.0.113.55', pairs: [[50000, 1032], [50000, 1032]] })],
      config: { ...defaultConfig, ignored_wan_packets: [{ proto: 'UDP', dpt_min: 'not-a-port' }] },
    }).length,
    1
  );
}

console.log('All Orbi WAN security alert analyzer tests passed!');
