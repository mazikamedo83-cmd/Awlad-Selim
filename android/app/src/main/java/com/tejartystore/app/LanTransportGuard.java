package com.tejartystore.app;

import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Native Android transport security guard:
 * Permits cleartext HTTP strictly for local loopback / RFC1918 LAN IPs / mDNS (.local),
 * while blocking all public/external cleartext HTTP requests before any socket is opened.
 */
public final class LanTransportGuard {
    private static final Pattern IPV4_PATTERN =
        Pattern.compile("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$");
    private static final Pattern IPV6_ULA_PATTERN =
        Pattern.compile("^f[cd][0-9a-f]{2}:[0-9a-f:]+$");
    private static final Pattern IPV6_LINK_LOCAL_PATTERN =
        Pattern.compile("^fe80:(?:[0-9a-f:]+)?(?:%[a-z0-9_.-]+)?$");

    private LanTransportGuard() {}

    public static boolean isPermittedUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            return false;
        }
        try {
            return isPermittedUri(Uri.parse(rawUrl.trim()));
        } catch (Exception ignored) {
            return false;
        }
    }

    public static boolean isPermittedUri(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if (scheme == null || scheme.trim().isEmpty()) {
            // Relative path on local Capacitor origin
            return true;
        }
        String cleanScheme = scheme.trim().toLowerCase(Locale.ROOT);
        if (
            "https".equals(cleanScheme) ||
            "capacitor".equals(cleanScheme) ||
            "ionic".equals(cleanScheme) ||
            "file".equals(cleanScheme) ||
            "data".equals(cleanScheme) ||
            "blob".equals(cleanScheme) ||
            "about".equals(cleanScheme)
        ) {
            return true;
        }

        if ("http".equals(cleanScheme)) {
            return isLocalOrLanHost(uri.getHost());
        }

        return false;
    }

    public static boolean isLocalOrLanHost(String host) {
        if (host == null) return false;
        String cleanHost = host.trim().toLowerCase(Locale.ROOT);
        if (cleanHost.startsWith("[") && cleanHost.endsWith("]")) {
            cleanHost = cleanHost.substring(1, cleanHost.length() - 1);
        }
        if (cleanHost.isEmpty()) return false;

        if (
            "localhost".equals(cleanHost) ||
            "127.0.0.1".equals(cleanHost) ||
            "::1".equals(cleanHost) ||
            "10.0.2.2".equals(cleanHost) ||
            "tejarty-store-server".equals(cleanHost) ||
            "awlad-selim-server".equals(cleanHost) ||
            cleanHost.endsWith(".local")
        ) {
            return true;
        }

        if (
            IPV6_ULA_PATTERN.matcher(cleanHost).matches() ||
            IPV6_LINK_LOCAL_PATTERN.matcher(cleanHost).matches()
        ) {
            return true;
        }

        return isPrivateOrLoopbackIpv4(cleanHost);
    }

    private static boolean isPrivateOrLoopbackIpv4(String host) {
        Matcher m = IPV4_PATTERN.matcher(host);
        if (!m.matches()) return false;
        try {
            int a = Integer.parseInt(m.group(1));
            int b = Integer.parseInt(m.group(2));
            int c = Integer.parseInt(m.group(3));
            int d = Integer.parseInt(m.group(4));
            if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) {
                return false;
            }
            if (a == 10 || a == 127) return true;
            if (a == 192 && b == 168) return true;
            if (a == 172 && b >= 16 && b <= 31) return true;
            if (a == 169 && b == 254) return true;
            return false;
        } catch (NumberFormatException ignored) {
            return false;
        }
    }

    public static Uri extractTargetUriFromWebRequest(WebResourceRequest request, String proxyInterceptorPrefix) {
        if (request == null || request.getUrl() == null) return null;
        Uri uri = request.getUrl();
        String path = uri.getPath();
        if (path != null && proxyInterceptorPrefix != null && path.startsWith(proxyInterceptorPrefix)) {
            String proxiedTarget = uri.getQueryParameter("u");
            if (proxiedTarget != null && !proxiedTarget.trim().isEmpty()) {
                return Uri.parse(proxiedTarget.trim());
            }
        }
        return uri;
    }

    public static WebResourceResponse createBlockedCleartextResponse() {
        byte[] body = "{\"ok\":false,\"code\":\"HTTPS_REQUIRED_FOR_REMOTE\",\"error\":\"Blocked non-LAN cleartext HTTP request on Android.\"}"
            .getBytes(StandardCharsets.UTF_8);
        return new WebResourceResponse(
            "application/json",
            "UTF-8",
            403,
            "Forbidden",
            null,
            new ByteArrayInputStream(body)
        );
    }
}
