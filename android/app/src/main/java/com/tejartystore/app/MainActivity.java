package com.tejartystore.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.util.Locale;

public class MainActivity extends BridgeActivity {
    private boolean transportGuardAttached = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SecureVaultPlugin.class);
        registerPlugin(GuardedCapacitorHttpPlugin.class);
        registerPlugin(DeviceSettingsPlugin.class);
        registerPlugin(LanDiscoveryPlugin.class);
        registerPlugin(LocalSqlitePlugin.class);
        registerPlugin(NativePrintPlugin.class);
        super.onCreate(savedInstanceState);
        attachNativeTransportGuard();
    }

    @Override
    public void onStart() {
        super.onStart();
        attachNativeTransportGuard();
        normalizeWebViewRendering();
    }

    @Override
    public void onResume() {
        super.onResume();
        normalizeWebViewRendering();
    }

    private boolean isExternalNavigationIntent(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme() != null ? uri.getScheme().trim().toLowerCase(Locale.ROOT) : "";
        if ("geo".equals(scheme) || "tel".equals(scheme) || "mailto".equals(scheme) || "whatsapp".equals(scheme) || "sms".equals(scheme)) {
            return true;
        }
        if ("https".equals(scheme)) {
            String host = uri.getHost() != null ? uri.getHost().trim().toLowerCase(Locale.ROOT) : "";
            String path = uri.getPath() != null ? uri.getPath().trim().toLowerCase(Locale.ROOT) : "";
            if (
                "maps.google.com".equals(host) ||
                "maps.app.goo.gl".equals(host) ||
                "goo.gl".equals(host) && path.startsWith("/maps") ||
                ("www.google.com".equals(host) || "google.com".equals(host)) && path.startsWith("/maps")
            ) {
                return true;
            }
        }
        return false;
    }

    private void attachNativeTransportGuard() {
        if (this.bridge == null || transportGuardAttached) return;
        final Bridge activeBridge = this.bridge;
        activeBridge.setWebViewClient(new BridgeWebViewClient(activeBridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri targetUri = LanTransportGuard.extractTargetUriFromWebRequest(
                    request,
                    Bridge.CAPACITOR_HTTP_INTERCEPTOR_START
                );
                if (targetUri != null && !LanTransportGuard.isPermittedUri(targetUri)) {
                    return LanTransportGuard.createBlockedCleartextResponse();
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (request == null) return super.shouldOverrideUrlLoading(view, request);
                Uri targetUri = request.getUrl();
                if (isExternalNavigationIntent(targetUri)) {
                    try {
                        Intent intent = new Intent(Intent.ACTION_VIEW, targetUri);
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                    } catch (ActivityNotFoundException ignored) {
                        // Ignore gracefully if device has no Maps/Dialer handler
                    }
                    return true;
                }
                if (!LanTransportGuard.isPermittedUri(targetUri)) {
                    return true;
                }
                return super.shouldOverrideUrlLoading(view, request);
            }
        });
        transportGuardAttached = true;
    }

    private void normalizeWebViewRendering() {
        if (this.bridge == null) return;
        WebView webView = this.bridge.getWebView();
        if (webView == null) return;

        WebSettings settings = webView.getSettings();
        // Prevent OS accessibility font-size scaling from breaking ERP tables/buttons
        settings.setTextZoom(100);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setGeolocationEnabled(true);

        // Enforce consistent Light Design System even when Android Dark Theme is enabled
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            settings.setAlgorithmicDarkeningAllowed(false);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            @SuppressWarnings("deprecation")
            int forceDarkOff = WebSettings.FORCE_DARK_OFF;
            settings.setForceDark(forceDarkOff);
        }
    }
}
