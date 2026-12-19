package com.tejartystore.app;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "LanDiscovery")
public class LanDiscoveryPlugin extends Plugin {
    private static final int DEFAULT_UDP_DISCOVERY_PORT = 41234;
    private static final String DEFAULT_SERVICE_TYPE = "_tejarty._tcp.";
    private static final String LEGACY_SERVICE_TYPE = "_awladselim._tcp.";
    private static final String PROBE_MAGIC = "TEJARTY_DISCOVER_V1";
    private static final String LEGACY_PROBE_MAGIC = "AWLAD_SELIM_DISCOVER_V1";
    private static final String ANNOUNCE_TYPE = "TEJARTY_ANNOUNCE_V1";
    private static final String LEGACY_ANNOUNCE_TYPE = "AWLAD_SELIM_ANNOUNCE_V1";
    private static final String SERVICE_NAME = "TEJARTY STORE Enterprise Server";
    private static final String LEGACY_SERVICE_NAME = "AWLAD SELIM Enterprise Server";

    private final ExecutorService executor = Executors.newCachedThreadPool();

    private static class NetworkDiagInfo {
        boolean hasNetwork = false;
        boolean isWifi = false;
        boolean isEthernet = false;
        boolean isCellular = false;
        boolean wifiEnabled = false;
        String localIp = "";
        int prefixLength = 24;
        String subnetPrefix = "";
        String broadcastIp = "";
        String interfaceName = "";

        JSObject toJSObject() {
            JSObject obj = new JSObject();
            obj.put("hasNetwork", hasNetwork);
            obj.put("isWifi", isWifi);
            obj.put("isEthernet", isEthernet);
            obj.put("isCellular", isCellular);
            obj.put("wifiEnabled", wifiEnabled);
            obj.put("localIp", localIp);
            obj.put("prefixLength", prefixLength);
            obj.put("subnetPrefix", subnetPrefix);
            obj.put("broadcastIp", broadcastIp);
            obj.put("interfaceName", interfaceName);
            return obj;
        }
    }

    private NetworkDiagInfo collectNetworkDiagnostics() {
        NetworkDiagInfo info = new NetworkDiagInfo();
        Context ctx = getContext();

        try {
            WifiManager wm = (WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                info.wifiEnabled = wm.isWifiEnabled();
            }
        } catch (Exception ignored) {
            info.wifiEnabled = false;
        }

        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                Network activeNetwork = cm.getActiveNetwork();
                if (activeNetwork != null) {
                    NetworkCapabilities caps = cm.getNetworkCapabilities(activeNetwork);
                    if (caps != null) {
                        info.hasNetwork = true;
                        info.isWifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
                        info.isEthernet = caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET);
                        info.isCellular = caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
                    }
                    LinkProperties props = cm.getLinkProperties(activeNetwork);
                    if (props != null) {
                        info.interfaceName = props.getInterfaceName() != null ? props.getInterfaceName() : "";
                        for (LinkAddress linkAddr : props.getLinkAddresses()) {
                            InetAddress addr = linkAddr.getAddress();
                            if (addr instanceof Inet4Address && !addr.isLoopbackAddress() && !addr.isLinkLocalAddress()) {
                                info.localIp = addr.getHostAddress();
                                info.prefixLength = linkAddr.getPrefixLength();
                                break;
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {
            // Fall back to interface enumeration below
        }

        if (info.localIp.isEmpty()) {
            try {
                Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
                if (ifaces != null) {
                    for (NetworkInterface nif : Collections.list(ifaces)) {
                        if (!nif.isUp() || nif.isLoopback() || nif.isVirtual()) continue;
                        String nameLower = nif.getName().toLowerCase(Locale.ROOT);
                        if (nameLower.contains("rmnet") || nameLower.contains("tun") || nameLower.contains("ppp")) continue;
                        for (InterfaceAddress ia : nif.getInterfaceAddresses()) {
                            InetAddress addr = ia.getAddress();
                            if (addr instanceof Inet4Address && !addr.isLoopbackAddress() && !addr.isLinkLocalAddress()) {
                                info.localIp = addr.getHostAddress();
                                info.prefixLength = ia.getNetworkPrefixLength();
                                info.interfaceName = nif.getName();
                                if (ia.getBroadcast() != null) {
                                    info.broadcastIp = ia.getBroadcast().getHostAddress();
                                }
                                break;
                            }
                        }
                        if (!info.localIp.isEmpty()) break;
                    }
                }
            } catch (Exception ignored) {
                // Ignore enumeration error
            }
        }

        if (!info.localIp.isEmpty()) {
            String[] octets = info.localIp.split("\\.");
            if (octets.length == 4) {
                info.subnetPrefix = octets[0] + "." + octets[1] + "." + octets[2];
                if (info.broadcastIp.isEmpty()) {
                    info.broadcastIp = computeBroadcastIp(info.localIp, info.prefixLength);
                }
            }
        }

        return info;
    }

    private static String computeBroadcastIp(String ipv4, int prefixLength) {
        try {
            InetAddress addr = InetAddress.getByName(ipv4);
            byte[] bytes = addr.getAddress();
            if (bytes.length != 4) return "255.255.255.255";
            int ipInt = ((bytes[0] & 0xFF) << 24)
                | ((bytes[1] & 0xFF) << 16)
                | ((bytes[2] & 0xFF) << 8)
                | (bytes[3] & 0xFF);
            int clampedPrefix = Math.max(8, Math.min(30, prefixLength));
            int mask = clampedPrefix == 0 ? 0 : (0xFFFFFFFF << (32 - clampedPrefix));
            int bcast = ipInt | ~mask;
            return ((bcast >> 24) & 0xFF) + "."
                + ((bcast >> 16) & 0xFF) + "."
                + ((bcast >> 8) & 0xFF) + "."
                + (bcast & 0xFF);
        } catch (Exception ignored) {
            return "255.255.255.255";
        }
    }

    private static List<InetAddress> collectBroadcastTargets(NetworkDiagInfo diag) {
        Set<String> targets = new LinkedHashSet<>();
        if (diag.broadcastIp != null && !diag.broadcastIp.isEmpty()) {
            targets.add(diag.broadcastIp);
        }
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            if (ifaces != null) {
                for (NetworkInterface nif : Collections.list(ifaces)) {
                    if (!nif.isUp() || nif.isLoopback()) continue;
                    for (InterfaceAddress ia : nif.getInterfaceAddresses()) {
                        InetAddress bcast = ia.getBroadcast();
                        if (bcast instanceof Inet4Address) {
                            targets.add(bcast.getHostAddress());
                        }
                    }
                }
            }
        } catch (Exception ignored) {
            // ignore
        }
        targets.add("255.255.255.255");

        List<InetAddress> result = new ArrayList<>();
        for (String host : targets) {
            try {
                result.add(InetAddress.getByName(host));
            } catch (Exception ignored) {
                // ignore invalid target
            }
        }
        return result;
    }

    @PluginMethod
    public void getNetworkDiagnostics(PluginCall call) {
        NetworkDiagInfo diag = collectNetworkDiagnostics();
        JSObject out = diag.toJSObject();
        out.put("ok", true);
        call.resolve(out);
    }

    @PluginMethod
    public void discoverServers(PluginCall call) {
        int rawTimeout = call.getInt("timeoutMs", 2200);
        final int timeoutMs = Math.max(800, Math.min(5000, rawTimeout));
        final int udpPort = call.getInt("udpPort", DEFAULT_UDP_DISCOVERY_PORT);
        String rawServiceType = call.getString("serviceType", DEFAULT_SERVICE_TYPE);
        final String serviceType = (rawServiceType != null && !rawServiceType.trim().isEmpty())
            ? rawServiceType.trim()
            : DEFAULT_SERVICE_TYPE;

        executor.execute(() -> {
            NetworkDiagInfo diag = collectNetworkDiagnostics();
            Map<String, JSObject> discoveredMap = Collections.synchronizedMap(new LinkedHashMap<>());
            long startedAt = System.currentTimeMillis();

            WifiManager.MulticastLock multicastLock = null;
            try {
                WifiManager wm = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    multicastLock = wm.createMulticastLock("TejartyLanDiscovery");
                    multicastLock.setReferenceCounted(true);
                    multicastLock.acquire();
                }
            } catch (Exception ignored) {
                multicastLock = null;
            }

            NsdManager nsdManager = null;
            List<NsdManager.DiscoveryListener> nsdDiscoveryListeners = Collections.synchronizedList(new ArrayList<>());
            final AtomicBoolean nsdRegistered = new AtomicBoolean(false);
            CountDownLatch finishLatch = new CountDownLatch(2);

            try {
                // Thread 1: UDP Broadcast Probe
                executor.execute(() -> {
                    DatagramSocket socket = null;
                    try {
                        socket = new DatagramSocket();
                        socket.setBroadcast(true);
                        socket.setSoTimeout(300);

                        String requestId = UUID.randomUUID().toString().substring(0, 8);
                        JSONObject probeObj = new JSONObject();
                        probeObj.put("type", PROBE_MAGIC);
                        probeObj.put("requestId", requestId);
                        byte[] probeBytes = probeObj.toString().getBytes(StandardCharsets.UTF_8);

                        JSONObject legacyProbeObj = new JSONObject();
                        legacyProbeObj.put("type", LEGACY_PROBE_MAGIC);
                        legacyProbeObj.put("requestId", requestId);
                        byte[] legacyProbeBytes = legacyProbeObj.toString().getBytes(StandardCharsets.UTF_8);

                        List<InetAddress> targets = collectBroadcastTargets(diag);
                        for (InetAddress target : targets) {
                            try {
                                socket.send(new DatagramPacket(probeBytes, probeBytes.length, target, udpPort));
                                socket.send(new DatagramPacket(legacyProbeBytes, legacyProbeBytes.length, target, udpPort));
                            } catch (Exception ignored) {
                                // Continue sending to other broadcast targets
                            }
                        }

                        long deadline = System.currentTimeMillis() + timeoutMs;
                        boolean resent = false;
                        byte[] recvBuf = new byte[4096];

                        while (System.currentTimeMillis() < deadline) {
                            if (!resent && System.currentTimeMillis() - startedAt > 280) {
                                resent = true;
                                for (InetAddress target : targets) {
                                    try {
                                        socket.send(new DatagramPacket(probeBytes, probeBytes.length, target, udpPort));
                                        socket.send(new DatagramPacket(legacyProbeBytes, legacyProbeBytes.length, target, udpPort));
                                    } catch (Exception ignored) {
                                        // ignore
                                    }
                                }
                            }
                            DatagramPacket packet = new DatagramPacket(recvBuf, recvBuf.length);
                            try {
                                socket.receive(packet);
                                String text = new String(packet.getData(), packet.getOffset(), packet.getLength(), StandardCharsets.UTF_8).trim();
                                if (!text.startsWith("{")) continue;
                                JSONObject json = new JSONObject(text);
                                String respType = json.optString("type");
                                String respService = json.optString("service");
                                String respLegacyService = json.optString("legacyService");
                                boolean matchedType = ANNOUNCE_TYPE.equals(respType) || LEGACY_ANNOUNCE_TYPE.equals(respType);
                                boolean matchedService =
                                    SERVICE_NAME.equals(respService) ||
                                    LEGACY_SERVICE_NAME.equals(respService) ||
                                    LEGACY_SERVICE_NAME.equals(respLegacyService);
                                if (!matchedType && !matchedService) {
                                    continue;
                                }

                                int port = json.optInt("port", 3000);
                                String serverId = json.optString("serverId", json.optString("installationId", ""));
                                String companyName = json.optString("companyName", "شركة المستقبل لتجارة الجملة");
                                String hostname = json.optString("hostname", "");
                                String senderIp = packet.getAddress() != null ? packet.getAddress().getHostAddress() : "";
                                String primaryUrl = json.optString("primaryLanUrl", "");
                                if (primaryUrl.isEmpty() && !senderIp.isEmpty()) {
                                    primaryUrl = "http://" + senderIp + ":" + port;
                                }

                                JSONArray lanArr = json.optJSONArray("lanUrls");
                                Set<String> candidateUrls = new LinkedHashSet<>();
                                if (!senderIp.isEmpty()) {
                                    candidateUrls.add("http://" + senderIp + ":" + port);
                                }
                                if (!primaryUrl.isEmpty() && !primaryUrl.contains("127.0.0.1")) {
                                    candidateUrls.add(primaryUrl);
                                }
                                if (lanArr != null) {
                                    for (int i = 0; i < lanArr.length(); i++) {
                                        String u = lanArr.optString(i, "");
                                        if (!u.isEmpty() && !u.contains("127.0.0.1")) {
                                            candidateUrls.add(u);
                                        }
                                    }
                                }

                                for (String url : candidateUrls) {
                                    if (!LanTransportGuard.isPermittedUrl(url)) continue;
                                    JSObject entry = new JSObject();
                                    entry.put("url", url);
                                    entry.put("port", port);
                                    entry.put("serverId", serverId);
                                    entry.put("installationId", serverId);
                                    entry.put("companyName", companyName);
                                    entry.put("hostname", hostname);
                                    entry.put("source", "udp_broadcast");
                                    entry.put("latencyMs", (int) Math.max(1, System.currentTimeMillis() - startedAt));
                                    discoveredMap.putIfAbsent(url, entry);
                                }
                            } catch (SocketTimeoutException ignored) {
                                // Poll loop continues until deadline
                            } catch (Exception ignored) {
                                // Ignore malformed packet
                            }
                        }
                    } catch (Exception ignored) {
                        // Ignore UDP probe failure cleanly
                    } finally {
                        if (socket != null) {
                            try {
                                socket.close();
                            } catch (Exception ignored) {
                                // ignore
                            }
                        }
                        finishLatch.countDown();
                    }
                });

                // Thread 2: mDNS (NsdManager) Discovery
                try {
                    nsdManager = (NsdManager) getContext().getSystemService(Context.NSD_SERVICE);
                } catch (Exception ignored) {
                    nsdManager = null;
                }

                if (nsdManager != null) {
                    final NsdManager activeNsd = nsdManager;
                    List<String> serviceTypesToDiscover = new ArrayList<>();
                    serviceTypesToDiscover.add(serviceType);
                    if (!LEGACY_SERVICE_TYPE.equals(serviceType)) {
                        serviceTypesToDiscover.add(LEGACY_SERVICE_TYPE);
                    }
                    if (!DEFAULT_SERVICE_TYPE.equals(serviceType) && !serviceTypesToDiscover.contains(DEFAULT_SERVICE_TYPE)) {
                        serviceTypesToDiscover.add(DEFAULT_SERVICE_TYPE);
                    }

                    for (final String targetServiceType : serviceTypesToDiscover) {
                        final AtomicBoolean listenerActive = new AtomicBoolean(false);
                        final NsdManager.DiscoveryListener listener = new NsdManager.DiscoveryListener() {
                            @Override
                            public void onDiscoveryStarted(String regType) {
                                listenerActive.set(true);
                                nsdRegistered.set(true);
                            }

                            @Override
                            public void onServiceFound(NsdServiceInfo serviceInfo) {
                                if (serviceInfo == null) return;
                                try {
                                    resolveNsdServiceCompat(activeNsd, serviceInfo, discoveredMap, startedAt);
                                } catch (Exception ignored) {
                                    // ignore individual resolve failure
                                }
                            }

                            @Override
                            public void onServiceLost(NsdServiceInfo serviceInfo) {}

                            @Override
                            public void onDiscoveryStopped(String stoppedType) {
                                listenerActive.set(false);
                            }

                            @Override
                            public void onStartDiscoveryFailed(String failedType, int errorCode) {
                                listenerActive.set(false);
                            }

                            @Override
                            public void onStopDiscoveryFailed(String failedType, int errorCode) {
                                listenerActive.set(false);
                            }
                        };
                        try {
                            activeNsd.discoverServices(targetServiceType, NsdManager.PROTOCOL_DNS_SD, listener);
                            nsdDiscoveryListeners.add(listener);
                        } catch (Exception ignored) {
                            listenerActive.set(false);
                        }
                    }
                }

                executor.execute(() -> {
                    try {
                        Thread.sleep(Math.min(timeoutMs, 1800));
                    } catch (InterruptedException ignored) {
                        Thread.currentThread().interrupt();
                    } finally {
                        finishLatch.countDown();
                    }
                });

                try {
                    finishLatch.await(timeoutMs + 400L, TimeUnit.MILLISECONDS);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            } finally {
                if (nsdManager != null && nsdRegistered.get()) {
                    for (NsdManager.DiscoveryListener listener : nsdDiscoveryListeners) {
                        try {
                            nsdManager.stopServiceDiscovery(listener);
                        } catch (Exception ignored) {
                            // ignore cleanup error
                        }
                    }
                }
                if (multicastLock != null && multicastLock.isHeld()) {
                    try {
                        multicastLock.release();
                    } catch (Exception ignored) {
                        // ignore cleanup error
                    }
                }
            }

            JSArray servers = new JSArray();
            for (JSObject item : discoveredMap.values()) {
                servers.put(item);
            }

            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("diagnostics", diag.toJSObject());
            res.put("servers", servers);
            call.resolve(res);
        });
    }

    @SuppressWarnings("deprecation")
    private void resolveNsdServiceCompat(
        NsdManager nsdManager,
        NsdServiceInfo serviceInfo,
        Map<String, JSObject> discoveredMap,
        long startedAt
    ) {
        nsdManager.resolveService(serviceInfo, new NsdManager.ResolveListener() {
            @Override
            public void onResolveFailed(NsdServiceInfo si, int errorCode) {}

            @Override
            public void onServiceResolved(NsdServiceInfo resolved) {
                if (resolved == null) return;
                InetAddress host = resolved.getHost();
                int port = resolved.getPort() > 0 ? resolved.getPort() : 3000;
                if (host == null) return;
                String ip = host.getHostAddress();
                if (ip == null || ip.isEmpty() || ip.startsWith("127.")) return;
                String url = "http://" + ip + ":" + port;
                if (!LanTransportGuard.isPermittedUrl(url)) return;

                String serverId = "";
                String companyName = "";
                try {
                    Map<String, byte[]> attrs = resolved.getAttributes();
                    if (attrs != null) {
                        if (attrs.get("serverId") != null) {
                            serverId = new String(attrs.get("serverId"), StandardCharsets.UTF_8);
                        }
                        if (attrs.get("company") != null) {
                            companyName = new String(attrs.get("company"), StandardCharsets.UTF_8);
                        }
                    }
                } catch (Exception ignored) {
                    // ignore optional TXT attrs
                }

                JSObject entry = new JSObject();
                entry.put("url", url);
                entry.put("port", port);
                entry.put("serverId", serverId);
                entry.put("installationId", serverId);
                entry.put("companyName", companyName);
                entry.put("hostname", resolved.getServiceName() != null ? resolved.getServiceName() : "");
                entry.put("source", "mdns");
                entry.put("latencyMs", (int) Math.max(1, System.currentTimeMillis() - startedAt));
                discoveredMap.putIfAbsent(url, entry);
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        executor.shutdownNow();
    }
}
