package com.tejartystore.app;

import android.Manifest;
import android.webkit.JavascriptInterface;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.plugin.CapacitorHttp;

/**
 * Wraps CapacitorHttp natively to reject any cleartext HTTP request targeting
 * non-LAN / public internet hosts before HttpRequestHandler opens a socket.
 */
@CapacitorPlugin(
    name = "CapacitorHttp",
    permissions = {
        @Permission(strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }, alias = "HttpWrite"),
        @Permission(strings = { Manifest.permission.READ_EXTERNAL_STORAGE }, alias = "HttpRead")
    }
)
public class GuardedCapacitorHttpPlugin extends CapacitorHttp {

    private boolean assertPermittedTransport(PluginCall call) {
        String urlString = call.getString("url", "");
        if (!LanTransportGuard.isPermittedUrl(urlString)) {
            call.reject(
                "Unencrypted HTTP is restricted to the local network on Android. Use HTTPS for remote servers.",
                "HTTPS_REQUIRED_FOR_REMOTE"
            );
            return false;
        }
        return true;
    }

    @Override
    @JavascriptInterface
    public boolean isEnabled() {
        return super.isEnabled();
    }

    @Override
    @PluginMethod
    public void request(final PluginCall call) {
        if (!assertPermittedTransport(call)) return;
        super.request(call);
    }

    @Override
    @PluginMethod
    public void get(final PluginCall call) {
        if (!assertPermittedTransport(call)) return;
        super.get(call);
    }

    @Override
    @PluginMethod
    public void post(final PluginCall call) {
        if (!assertPermittedTransport(call)) return;
        super.post(call);
    }

    @Override
    @PluginMethod
    public void put(final PluginCall call) {
        if (!assertPermittedTransport(call)) return;
        super.put(call);
    }

    @Override
    @PluginMethod
    public void patch(final PluginCall call) {
        if (!assertPermittedTransport(call)) return;
        super.patch(call);
    }

    @Override
    @PluginMethod
    public void delete(final PluginCall call) {
        if (!assertPermittedTransport(call)) return;
        super.delete(call);
    }
}
