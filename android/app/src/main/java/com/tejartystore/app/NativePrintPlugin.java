package com.tejartystore.app;

import android.app.Activity;
import android.content.Context;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintJob;
import android.print.PrintManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "NativePrint")
public class NativePrintPlugin extends Plugin {
    @PluginMethod
    public void printHtmlDocument(final PluginCall call) {
        final String html = call.getString("html", "");
        final String rawJobName = call.getString("jobName", "TEJARTY-INVOICE");
        final String format = call.getString("format", "a4");

        if (html == null || html.trim().isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "Empty HTML document");
            call.resolve(err);
            return;
        }

        final Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "Activity unavailable for printing");
            call.resolve(err);
            return;
        }

        final String jobName = sanitizeJobName(rawJobName);

        activity.runOnUiThread(() -> {
            final AtomicBoolean settled = new AtomicBoolean(false);
            try {
                final WebView webView = new WebView(activity);
                WebSettings settings = webView.getSettings();
                settings.setJavaScriptEnabled(false);
                settings.setAllowFileAccess(false);
                settings.setAllowContentAccess(false);
                settings.setDomStorageEnabled(false);
                settings.setLoadWithOverviewMode(true);
                settings.setUseWideViewPort(true);
                settings.setTextZoom(100);

                webView.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageFinished(WebView view, String url) {
                        if (!settled.compareAndSet(false, true)) return;
                        try {
                            PrintManager printManager = (PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
                            if (printManager == null) {
                                JSObject err = new JSObject();
                                err.put("ok", false);
                                err.put("error", "Android PrintManager service unavailable");
                                call.resolve(err);
                                return;
                            }

                            PrintAttributes.Builder attrBuilder = new PrintAttributes.Builder();
                            if ("thermal58".equalsIgnoreCase(format)) {
                                attrBuilder.setMediaSize(new PrintAttributes.MediaSize("ROLL_58", "58mm Thermal", 2283, 11690));
                                attrBuilder.setMinMargins(PrintAttributes.Margins.NO_MARGINS);
                            } else if ("thermal80".equalsIgnoreCase(format)) {
                                attrBuilder.setMediaSize(new PrintAttributes.MediaSize("ROLL_80", "80mm Thermal", 3150, 11690));
                                attrBuilder.setMinMargins(PrintAttributes.Margins.NO_MARGINS);
                            } else {
                                attrBuilder.setMediaSize(PrintAttributes.MediaSize.ISO_A4);
                            }

                            PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(jobName);
                            PrintJob printJob = printManager.print(jobName, adapter, attrBuilder.build());

                            JSObject res = new JSObject();
                            res.put("ok", printJob != null);
                            res.put("status", printJob != null ? "os_dialog_dispatched" : "failed");
                            if (printJob == null) {
                                res.put("error", "Android print job could not be created");
                            }
                            call.resolve(res);
                        } catch (Exception ex) {
                            JSObject err = new JSObject();
                            err.put("ok", false);
                            err.put("error", ex.getMessage() != null ? ex.getMessage() : "Android printing failed");
                            call.resolve(err);
                        }
                    }

                    @Override
                    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                        if (request != null && !request.isForMainFrame()) return;
                        if (!settled.compareAndSet(false, true)) return;
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "Failed to render printable HTML on Android");
                        call.resolve(err);
                    }
                });

                webView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
            } catch (Exception ex) {
                if (settled.compareAndSet(false, true)) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", ex.getMessage() != null ? ex.getMessage() : "Unable to initialize WebView printer");
                    call.resolve(err);
                }
            }
        });
    }

    private String sanitizeJobName(String raw) {
        if (raw == null || raw.trim().isEmpty()) return "TEJARTY-INVOICE";
        String cleaned = raw.replaceAll("[^a-zA-Z0-9._-]+", "_");
        return cleaned.length() > 64 ? cleaned.substring(0, 64) : cleaned;
    }
}
