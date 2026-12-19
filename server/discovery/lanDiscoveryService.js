import dgram from 'node:dgram';
import os from 'node:os';

export const DISCOVERY_UDP_PORT = 41234;
export const DISCOVERY_PROBE_MAGIC = 'AWLAD_SELIM_DISCOVER_V1';
export const TEJARTY_DISCOVERY_PROBE_MAGIC = 'TEJARTY_DISCOVER_V1';
export const DISCOVERY_ANNOUNCE_TYPE = 'AWLAD_SELIM_ANNOUNCE_V1';
export const TEJARTY_DISCOVERY_ANNOUNCE_TYPE = 'TEJARTY_ANNOUNCE_V1';
export const MDNS_MULTICAST_ADDR = '224.0.0.251';
export const MDNS_PORT = 5353;
export const MDNS_SERVICE_TYPE = '_awladselim._tcp.local';
export const TEJARTY_MDNS_SERVICE_TYPE = '_tejarty._tcp.local';
export const MDNS_SERVICES_ENUM = '_services._dns-sd._udp.local';

function resolveDiscoveryHttpPort(portInput) {
  const candidates = [
    portInput,
    process.env.TEJARTY_ACTIVE_PORT,
    process.env.AWLAD_ACTIVE_PORT,
    process.env.PORT,
    process.env.API_PORT,
  ];
  for (const raw of candidates) {
    if (raw === undefined || raw === null) continue;
    const cleaned = String(raw).trim();
    if (!/^\d+$/.test(cleaned)) continue;
    const parsed = Number.parseInt(cleaned, 10);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      return parsed;
    }
  }
  return 3000;
}

export function isPrivateLanIpv4(ip) {
  const m = String(ip || '').trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

export function isLoopbackOrInvalidAddress(ip) {
  const clean = String(ip || '').trim().toLowerCase();
  if (!clean) return true;
  if (clean === 'localhost' || clean === '::1' || clean.startsWith('127.') || clean.startsWith('169.254.')) {
    return true;
  }
  return false;
}

function calcBroadcastIpv4(ip, netmask) {
  const ipParts = String(ip || '').split('.').map((n) => Number(n));
  const maskParts = String(netmask || '255.255.255.0').split('.').map((n) => Number(n));
  if (ipParts.length !== 4 || maskParts.length !== 4) return '255.255.255.255';
  if (ipParts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return '255.255.255.255';
  if (maskParts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return '255.255.255.255';
  return ipParts.map((oct, idx) => (oct | (~maskParts[idx] & 255)) >>> 0).join('.');
}

/**
 * @param {number} [port=3000]
 * @param {Record<string, any[]> | null} [interfacesInput=null]
 */
export function listValidLanInterfaces(port = 3000, interfacesInput = null) {
  const activePort = resolveDiscoveryHttpPort(port);
  const nets = interfacesInput || os.networkInterfaces();
  const candidates = [];
  const seenIps = new Set();

  for (const [ifaceName, list] of Object.entries(nets)) {
    if (!Array.isArray(list)) continue;
    for (const iface of list) {
      if (!iface || (iface.family !== 'IPv4' && iface.family !== 4) || iface.internal) continue;
      const ip = String(iface.address || '').trim();
      if (!ip || isLoopbackOrInvalidAddress(ip) || seenIps.has(ip)) continue;

      const lower = String(ifaceName || '').toLowerCase();
      const isVirtualAdapter = /virtual|vmware|vbox|hyper-v|wsl|docker|vethernet|loopback|tailscale|zerotier|tun|tap/i.test(
        lower
      );
      let score = isVirtualAdapter ? 0 : 100;
      if (isPrivateLanIpv4(ip)) score += 50;
      if (/wi-?fi|wlan|ethernet|lan|eth\d|en\d/i.test(lower)) score += 20;
      if (ip.startsWith('192.168.')) score += 10;

      seenIps.add(ip);
      candidates.push({
        ifaceName,
        ip,
        netmask: String(iface.netmask || '255.255.255.0'),
        broadcastIp: calcBroadcastIpv4(ip, iface.netmask),
        url: `http://${ip}:${activePort}`,
        score,
        isVirtualAdapter,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

function encodeDnsName(name) {
  const clean = String(name || '').replace(/\.+$/, '');
  if (!clean) return Buffer.from([0]);
  const labels = clean.split('.').filter(Boolean);
  const parts = [];
  for (const label of labels) {
    const buf = Buffer.from(label, 'utf8').subarray(0, 63);
    parts.push(Buffer.from([buf.length]), buf);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function decodeDnsName(msg, offset) {
  const labels = [];
  let pos = offset;
  let jumped = false;
  let nextOffset = offset;
  let safety = 0;

  while (pos < msg.length && safety < 64) {
    safety++;
    const len = msg[pos];
    if (len === 0) {
      if (!jumped) nextOffset = pos + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= msg.length) break;
      const ptr = ((len & 0x3f) << 8) | msg[pos + 1];
      if (!jumped) nextOffset = pos + 2;
      pos = ptr;
      jumped = true;
      continue;
    }
    pos += 1;
    if (pos + len > msg.length) break;
    labels.push(msg.subarray(pos, pos + len).toString('utf8'));
    pos += len;
    if (!jumped) nextOffset = pos;
  }

  return { name: labels.join('.').toLowerCase(), nextOffset };
}

function encodeDnsRecord(name, type, cls, ttl, rdata) {
  const header = Buffer.alloc(10);
  header.writeUInt16BE(type, 0);
  header.writeUInt16BE(cls, 2);
  header.writeUInt32BE(ttl, 4);
  header.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([encodeDnsName(name), header, rdata]);
}

function encodeTxtRdata(entries) {
  const chunks = [];
  for (const raw of entries) {
    const buf = Buffer.from(String(raw || ''), 'utf8').subarray(0, 250);
    chunks.push(Buffer.from([buf.length]), buf);
  }
  if (chunks.length === 0) chunks.push(Buffer.from([0]));
  return Buffer.concat(chunks);
}

function encodeSrvRdata(priority, weight, port, target) {
  const prefix = Buffer.alloc(6);
  prefix.writeUInt16BE(priority, 0);
  prefix.writeUInt16BE(weight, 2);
  prefix.writeUInt16BE(port, 4);
  return Buffer.concat([prefix, encodeDnsName(target)]);
}

function encodeIpv4Rdata(ip) {
  const parts = String(ip || '').split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return Buffer.from(parts);
}

function buildMdnsAnnouncementPacket({ httpPort, serverId, companyName, lanIfaces, ttl = 120 }) {
  const safeId = String(serverId || 'server')
    .replace(/[^a-zA-Z0-9-]/g, '')
    .toLowerCase()
    .slice(0, 16) || 'server';
  const tejartyInstanceName = `tejarty-${safeId}.${TEJARTY_MDNS_SERVICE_TYPE}`;
  const tejartyHostTarget = `tejarty-${safeId}.local`;
  const instanceName = `awlad-selim-${safeId}.${MDNS_SERVICE_TYPE}`;
  const hostTarget = `awlad-selim-${safeId}.local`;
  const primaryLanUrl = lanIfaces[0]?.url || '';

  const txtEntries = [
    'v=2',
    'service=TEJARTY STORE Enterprise Server',
    'legacyService=AWLAD SELIM Enterprise Server',
    `port=${Number(httpPort || 3000)}`,
    `serverId=${String(serverId || '')}`,
    primaryLanUrl ? `primaryUrl=${primaryLanUrl}` : '',
    companyName ? `company=${String(companyName).slice(0, 80)}` : '',
  ].filter(Boolean);

  const answers = [
    encodeDnsRecord(TEJARTY_MDNS_SERVICE_TYPE, 12, 1, ttl, encodeDnsName(tejartyInstanceName)), // PTR (TEJARTY)
    encodeDnsRecord(MDNS_SERVICES_ENUM, 12, 1, ttl, encodeDnsName(TEJARTY_MDNS_SERVICE_TYPE)), // PTR enum (TEJARTY)
    encodeDnsRecord(tejartyInstanceName, 33, 0x8001, ttl, encodeSrvRdata(0, 0, Number(httpPort || 3000), tejartyHostTarget)), // SRV (TEJARTY)
    encodeDnsRecord(tejartyInstanceName, 16, 0x8001, ttl, encodeTxtRdata(txtEntries)), // TXT (TEJARTY)
    encodeDnsRecord(MDNS_SERVICE_TYPE, 12, 1, ttl, encodeDnsName(instanceName)), // PTR (legacy)
    encodeDnsRecord(MDNS_SERVICES_ENUM, 12, 1, ttl, encodeDnsName(MDNS_SERVICE_TYPE)), // PTR enum (legacy)
    encodeDnsRecord(instanceName, 33, 0x8001, ttl, encodeSrvRdata(0, 0, Number(httpPort || 3000), hostTarget)), // SRV (legacy)
    encodeDnsRecord(instanceName, 16, 0x8001, ttl, encodeTxtRdata(txtEntries)), // TXT (legacy)
  ];

  for (const iface of lanIfaces.slice(0, 4)) {
    const ipBuf = encodeIpv4Rdata(iface.ip);
    if (ipBuf) {
      answers.push(encodeDnsRecord(tejartyHostTarget, 1, 0x8001, ttl, ipBuf)); // A (TEJARTY)
      answers.push(encodeDnsRecord(hostTarget, 1, 0x8001, ttl, ipBuf)); // A (legacy)
    }
  }

  const hdr = Buffer.alloc(12);
  hdr.writeUInt16BE(0, 0); // ID 0 per RFC 6762
  hdr.writeUInt16BE(0x8400, 2); // Standard query response + authoritative
  hdr.writeUInt16BE(0, 4); // QDCOUNT
  hdr.writeUInt16BE(answers.length, 6); // ANCOUNT
  hdr.writeUInt16BE(0, 8); // NSCOUNT
  hdr.writeUInt16BE(0, 10); // ARCOUNT
  return Buffer.concat([hdr, ...answers]);
}

function parseMdnsQuestions(msg) {
  if (!Buffer.isBuffer(msg) || msg.length < 12) return [];
  const flags = msg.readUInt16BE(2);
  if ((flags & 0x8000) !== 0) return []; // response packet, ignore
  const qdCount = msg.readUInt16BE(4);
  const questions = [];
  let offset = 12;
  for (let i = 0; i < qdCount && offset < msg.length; i++) {
    const decoded = decodeDnsName(msg, offset);
    offset = decoded.nextOffset;
    if (offset + 4 > msg.length) break;
    const qtype = msg.readUInt16BE(offset);
    const qclass = msg.readUInt16BE(offset + 2);
    offset += 4;
    questions.push({ name: decoded.name, qtype, qclass });
  }
  return questions;
}

export async function startLanDiscoveryService({
  httpPort,
  getServerMeta,
  udpPort = DISCOVERY_UDP_PORT,
  mdnsEnabled = true,
  mdnsPort = MDNS_PORT,
  beaconIntervalMs = 20000,
} = {}) {
  const activeHttpPort = Number(httpPort || 3000) || 3000;
  let udpSocket = null;
  let mdnsSocket = null;
  let beaconTimer = null;
  let closed = false;

  const runtimeStatus = {
    startedAt: new Date().toISOString(),
    httpPort: activeHttpPort,
    udpActive: false,
    udpPort: Number(udpPort ?? DISCOVERY_UDP_PORT),
    mdnsActive: false,
    mdnsPort: Number(mdnsPort ?? MDNS_PORT),
    serviceType: MDNS_SERVICE_TYPE,
    udpError: null,
    mdnsError: null,
    lastProbeAt: null,
    lastBeaconAt: null,
  };

  async function buildAnnouncementPayload(requestId = '', announceType = DISCOVERY_ANNOUNCE_TYPE) {
    let meta = {};
    if (typeof getServerMeta === 'function') {
      try {
        meta = (await getServerMeta()) || {};
      } catch {
        meta = {};
      }
    }
    const lanIfaces = listValidLanInterfaces(activeHttpPort);
    const lanUrls = lanIfaces.map((c) => c.url);
    return {
      lanIfaces,
      payload: {
        type: announceType,
        announceTypes: [TEJARTY_DISCOVERY_ANNOUNCE_TYPE, DISCOVERY_ANNOUNCE_TYPE],
        service: 'TEJARTY STORE Enterprise Server',
        legacyService: 'AWLAD SELIM Enterprise Server',
        version: '3.0.0',
        protocolVersion: '2',
        serverId: meta.serverId || meta.installationId || '',
        installationId: meta.serverId || meta.installationId || '',
        companyName: meta.companyName || 'تجارتي ستور',
        hostname: os.hostname(),
        port: activeHttpPort,
        primaryLanUrl: lanUrls[0] || '',
        lanUrls,
        ...(requestId ? { requestId } : {}),
        timestamp: new Date().toISOString(),
      },
    };
  }

  // 1. Start UDP Broadcast Probe Responder & Beacon
  try {
    udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    udpSocket.on('error', (err) => {
      runtimeStatus.udpError = err?.message || String(err);
      runtimeStatus.udpActive = false;
    });

    udpSocket.on('message', async (msg, rinfo) => {
      if (closed) return;
      const text = msg.toString('utf8').trim();
      if (!text) return;

      let isProbe = text === DISCOVERY_PROBE_MAGIC || text === TEJARTY_DISCOVERY_PROBE_MAGIC;
      let isTejartyProbe = text === TEJARTY_DISCOVERY_PROBE_MAGIC;
      let requestId = '';
      if (!isProbe && text.startsWith('{')) {
        try {
          const parsed = JSON.parse(text);
          if (
            parsed?.type === TEJARTY_DISCOVERY_PROBE_MAGIC ||
            parsed?.magic === TEJARTY_DISCOVERY_PROBE_MAGIC
          ) {
            isProbe = true;
            isTejartyProbe = true;
            requestId = String(parsed.requestId || '').slice(0, 64);
          } else if (
            parsed?.type === DISCOVERY_PROBE_MAGIC ||
            parsed?.magic === DISCOVERY_PROBE_MAGIC
          ) {
            isProbe = true;
            isTejartyProbe = false;
            requestId = String(parsed.requestId || '').slice(0, 64);
          }
        } catch {
          isProbe = false;
        }
      }
      if (!isProbe) return;

      runtimeStatus.lastProbeAt = new Date().toISOString();
      try {
        const announceType = isTejartyProbe ? TEJARTY_DISCOVERY_ANNOUNCE_TYPE : DISCOVERY_ANNOUNCE_TYPE;
        const { payload } = await buildAnnouncementPayload(requestId, announceType);
        const buf = Buffer.from(JSON.stringify(payload), 'utf8');
        udpSocket.send(buf, 0, buf.length, rinfo.port, rinfo.address, () => {});
      } catch {
        // Ignore transient reply failure
      }
    });

    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      udpSocket.once('error', (err) => {
        runtimeStatus.udpError = err?.message || String(err);
        runtimeStatus.udpActive = false;
        finish();
      });
      udpSocket.bind(runtimeStatus.udpPort, '0.0.0.0', () => {
        try {
          udpSocket.setBroadcast(true);
        } catch {
          // ignore
        }
        const addr = udpSocket.address();
        runtimeStatus.udpPort = typeof addr === 'object' && addr ? addr.port : runtimeStatus.udpPort;
        runtimeStatus.udpActive = true;
        runtimeStatus.udpError = null;
        finish();
      });
    });
  } catch (err) {
    runtimeStatus.udpError = err?.message || String(err);
    runtimeStatus.udpActive = false;
  }

  // 2. Start mDNS DNS-SD Responder (224.0.0.251:5353)
  if (mdnsEnabled) {
    try {
      mdnsSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

      mdnsSocket.on('error', (err) => {
        runtimeStatus.mdnsError = err?.message || String(err);
        runtimeStatus.mdnsActive = false;
      });

      const sendMdnsAnnouncement = async (ttl = 120) => {
        if (closed || !mdnsSocket || !runtimeStatus.mdnsActive) return;
        const { payload, lanIfaces } = await buildAnnouncementPayload();
        if (lanIfaces.length === 0) return;
        const packet = buildMdnsAnnouncementPacket({
          httpPort: activeHttpPort,
          serverId: payload.serverId,
          companyName: payload.companyName,
          lanIfaces,
          ttl,
        });
        try {
          mdnsSocket.send(packet, 0, packet.length, runtimeStatus.mdnsPort, MDNS_MULTICAST_ADDR, () => {});
          runtimeStatus.lastBeaconAt = new Date().toISOString();
        } catch {
          // ignore send errors
        }
      };

      mdnsSocket.on('message', async (msg, rinfo) => {
        if (closed) return;
        const questions = parseMdnsQuestions(msg);
        if (questions.length === 0) return;

        const matchesService = questions.some(
          (q) =>
            q.name === MDNS_SERVICE_TYPE ||
            q.name === TEJARTY_MDNS_SERVICE_TYPE ||
            q.name === MDNS_SERVICES_ENUM ||
            q.name.endsWith(`.${MDNS_SERVICE_TYPE}`) ||
            q.name.endsWith(`.${TEJARTY_MDNS_SERVICE_TYPE}`) ||
            (q.name.startsWith('awlad-selim-') && q.name.endsWith('.local')) ||
            (q.name.startsWith('tejarty-') && q.name.endsWith('.local'))
        );
        if (!matchesService) return;

        const { payload, lanIfaces } = await buildAnnouncementPayload();
        if (lanIfaces.length === 0) return;
        const packet = buildMdnsAnnouncementPacket({
          httpPort: activeHttpPort,
          serverId: payload.serverId,
          companyName: payload.companyName,
          lanIfaces,
          ttl: 120,
        });
        const unicastResponse = questions.some((q) => (q.qclass & 0x8000) !== 0);
        const destAddr = unicastResponse ? rinfo.address : MDNS_MULTICAST_ADDR;
        const destPort = unicastResponse ? rinfo.port : runtimeStatus.mdnsPort;
        try {
          mdnsSocket.send(packet, 0, packet.length, destPort, destAddr, () => {});
        } catch {
          // ignore reply failure
        }
      });

      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        mdnsSocket.once('error', (err) => {
          runtimeStatus.mdnsError = err?.message || String(err);
          runtimeStatus.mdnsActive = false;
          finish();
        });
        mdnsSocket.bind(runtimeStatus.mdnsPort, () => {
          const addr = mdnsSocket.address();
          runtimeStatus.mdnsPort = typeof addr === 'object' && addr ? addr.port : runtimeStatus.mdnsPort;
          for (const iface of listValidLanInterfaces(activeHttpPort)) {
            try {
              mdnsSocket.addMembership(MDNS_MULTICAST_ADDR, iface.ip);
            } catch {
              // ignore interface-specific multicast bind error
            }
          }
          try {
            mdnsSocket.addMembership(MDNS_MULTICAST_ADDR);
          } catch {
            // ignore default membership error
          }
          try {
            mdnsSocket.setMulticastTTL(255);
            mdnsSocket.setMulticastLoopback(true);
          } catch {
            // ignore
          }
          runtimeStatus.mdnsActive = true;
          runtimeStatus.mdnsError = null;
          finish();
        });
      });

      if (runtimeStatus.mdnsActive) {
        void sendMdnsAnnouncement(120);
      }

      if (beaconIntervalMs > 0) {
        beaconTimer = setInterval(() => {
          if (closed) return;
          void sendMdnsAnnouncement(120);
        }, beaconIntervalMs);
        beaconTimer.unref?.();
      }
    } catch (err) {
      runtimeStatus.mdnsError = err?.message || String(err);
      runtimeStatus.mdnsActive = false;
    }
  }

  return {
    getStatus() {
      const lanIfaces = listValidLanInterfaces(activeHttpPort);
      return {
        ...runtimeStatus,
        lanUrls: lanIfaces.map((c) => c.url),
        primaryLanUrl: lanIfaces[0]?.url || '',
      };
    },
    async close() {
      if (closed) return;
      closed = true;
      if (beaconTimer) {
        clearInterval(beaconTimer);
        beaconTimer = null;
      }
      if (mdnsSocket) {
        try {
          await new Promise((resolve) => mdnsSocket.close(() => resolve()));
        } catch {
          // ignore
        }
        mdnsSocket = null;
      }
      if (udpSocket) {
        try {
          await new Promise((resolve) => udpSocket.close(() => resolve()));
        } catch {
          // ignore
        }
        udpSocket = null;
      }
    },
  };
}
