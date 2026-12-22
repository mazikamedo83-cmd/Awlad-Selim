package com.tejartystore.app;

import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintJob;
import android.print.PrintManager;
import android.view.View;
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
import java.util.Collections;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "NativePrint")
public class NativePrintPlugin extends Plugin {
    // Keep strong references while Android PrintManager spools so GC never produces blank pages
    private static final Set<WebView> ACTIVE_PRINT_VIEWS =
            Collections.newSetFromMap(new ConcurrentHashMap<WebView, Boolean>());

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
            final WebView webView = new WebView(activity);
            ACTIVE_PRINT_VIEWS.add(webView);

            final Runnable releaseWebView = () -> {
                if (ACTIVE_PRINT_VIEWS.remove(webView)) {
                    try {
                        webView.stopLoading();
                        webView.destroy();
                    } catch (Exception ignored) {
                    }
                }
            };

            try {
                // Measure and lay out WebView at realistic paper dimensions before loading HTML
                // so flex/grid/table layouts never collapse to 0px and print blank pages.
                final int layoutWidthPx = "thermal58".equalsIgnoreCase(format)
                        ? 219
                        : "thermal80".equalsIgnoreCase(format) ? 302 : 794;
                final int layoutHeightPx = "a4".equalsIgnoreCase(format) ? 1123 : 1000;

                webView.setBackgroundColor(Color.WHITE);
                webView.measure(
                        View.MeasureSpec.makeMeasureSpec(layoutWidthPx, View.MeasureSpec.EXACTLY),
                        View.MeasureSpec.makeMeasureSpec(layoutHeightPx, View.MeasureSpec.EXACTLY)
                );
                webView.layout(0, 0, layoutWidthPx, layoutHeightPx);

                WebSettings settings = webView.getSettings();
                settings.setJavaScriptEnabled(false);
                settings.setAllowFileAccess(false);
                settings.setAllowContentAccess(false);
                settings.setDomStorageEnabled(false);
                settings.setLoadWithOverviewMode(true);
                settings.setUseWideViewPort(true);
                settings.setTextZoom(100);

                final Runnable dispatchPrint = () -> {
                    if (!settled.compareAndSet(false, true)) return;
                    try {
                        PrintManager printManager =
                                (PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
                        if (printManager == null) {
                            releaseWebView.run();
                            JSObject err = new JSObject();
                            err.put("ok", false);
                            err.put("error", "Android PrintManager service unavailable");
                            call.resolve(err);
                            return;
                        }

                        PrintAttributes.Builder attrBuilder = new PrintAttributes.Builder();
                        if ("thermal58".equalsIgnoreCase(format)) {
                            attrBuilder.setMediaSize(
                                    new PrintAttributes.MediaSize("ROLL_58", "58mm Thermal", 2283, 11690)
                            );
                        } else if ("thermal80".equalsIgnoreCase(format)) {
                            attrBuilder.setMediaSize(
                                    new PrintAttributes.MediaSize("ROLL_80", "80mm Thermal", 3150, 11690)
                            );
                        } else {
                            attrBuilder.setMediaSize(PrintAttributes.MediaSize.ISO_A4);
                        }
                        // Honor exact @page margins declared inside the invoice HTML
                        attrBuilder.setMinMargins(PrintAttributes.Margins.NO_MARGINS);

                        PrintDocumentAdapter adapter = webView.createPrintDocumentAdapter(jobName);
                        PrintJob printJob = printManager.print(jobName, adapter, attrBuilder.build());

                        JSObject res = new JSObject();
                        res.put("ok", printJob != null);
                        res.put("status", printJob != null ? "os_dialog_dispatched" : "failed");
                        if (printJob == null) {
                            res.put("error", "Android print job could not be created");
                            releaseWebView.run();
                        } else {
                            // Release strong reference cleanly once the print spooler finishes or times out
                            schedulePrintViewCleanup(printJob, releaseWebView, 0);
                        }
                        call.resolve(res);
                    } catch (Exception ex) {
                        releaseWebView.run();
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", ex.getMessage() != null ? ex.getMessage() : "Android printing failed");
                        call.resolve(err);
                    }
                };

                webView.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageFinished(WebView view, String url) {
                        if (settled.get()) return;
                        // Wait for Chromium WebView to commit its visual frame before creating PrintDocumentAdapter
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                            try {
                                view.postVisualStateCallback(1L, new WebView.VisualStateCallback() {
                                    @Override
                                    public void onComplete(long requestId) {
                                        dispatchPrint.run();
                                    }
                                });
                                new Handler(Looper.getMainLooper()).postDelayed(dispatchPrint, 350);
                                return;
                            } catch (Exception ignored) {
                            }
                        }
                        view.postDelayed(dispatchPrint, 250);
                    }

                    @Override
                    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                        if (request != null && !request.isForMainFrame()) return;
                        if (!settled.compareAndSet(false, true)) return;
                        releaseWebView.run();
                        JSObject err = new JSObject();
                        err.put("ok", false);
                        err.put("error", "Failed to render printable HTML on Android");
                        call.resolve(err);
                    }
                });

                webView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
            } catch (Exception ex) {
                if (settled.compareAndSet(false, true)) {
                    releaseWebView.run();
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", ex.getMessage() != null ? ex.getMessage() : "Unable to initialize WebView printer");
                    call.resolve(err);
                }
            }
        });
    }

    private void schedulePrintViewCleanup(final PrintJob printJob, final Runnable releaseWebView, final int attempt) {
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            try {
                if (printJob.isCompleted() || printJob.isCancelled() || printJob.isFailed() || attempt >= 24) {
                    releaseWebView.run();
                    return;
                }
                schedulePrintViewCleanup(printJob, releaseWebView, attempt + 1);
            } catch (Exception ignored) {
                releaseWebView.run();
            }
        }, 5000);
    }

    private String sanitizeJobName(String raw) {
        if (raw == null || raw.trim().isEmpty()) return "TEJARTY-INVOICE";
        String cleaned = raw.replaceAll("[^a-zA-Z0-9._-]+", "_");
        return cleaned.length() > 64 ? cleaned.substring(0, 64) : cleaned;
    }
}
