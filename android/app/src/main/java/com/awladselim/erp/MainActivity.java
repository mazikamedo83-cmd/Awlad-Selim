package com.awladselim.erp;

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

public class MainActivity extends BridgeActivity {
    private boolean transportGuardAttached = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SecureVaultPlugin.class);
        registerPlugin(GuardedCapacitorHttpPlugin.class);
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
                if (request != null && !LanTransportGuard.isPermittedUri(request.getUrl())) {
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
