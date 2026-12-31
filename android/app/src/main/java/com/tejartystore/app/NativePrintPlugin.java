package com.tejartystore.app;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Color;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import java.io.FileOutputStream;
import java.io.IOException;
import android.print.PrintJob;
import android.print.PrintManager;
import android.util.Base64;
import android.view.View;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Collections;
import java.util.HashMap;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "NativePrint")
public class NativePrintPlugin extends Plugin {
    // Keep strong references while Android PrintManager spools so GC never produces blank pages
    private static final Set<WebView> ACTIVE_PRINT_VIEWS =
            Collections.newSetFromMap(new ConcurrentHashMap<WebView, Boolean>());

    private static final String ACTION_USB_PERMISSION = "com.tejartystore.app.USB_PRINTER_PERMISSION";

    private boolean isLikelyThermalPrinter(UsbDevice device) {
        if (device == null) return false;
        int vid = device.getVendorId();
        if (vid == 0x0483 || vid == 0x0416 || vid == 0x1FC9 || vid == 0x0FE6) return true;
        String name = (device.getProductName() != null ? device.getProductName() : "").toLowerCase();
        String mfg = (device.getManufacturerName() != null ? device.getManufacturerName() : "").toLowerCase();
        if (name.contains("xprinter") || name.contains("q808") || name.contains("q805") || name.contains("xp-80") || name.contains("printer") || mfg.contains("xprinter")) {
            return true;
        }
        for (int i = 0; i < device.getInterfaceCount(); i++) {
            UsbInterface intf = device.getInterface(i);
            if (intf != null && intf.getInterfaceClass() == UsbConstants.USB_CLASS_PRINTER) {
                return true;
            }
        }
        return false;
    }

    @PluginMethod
    public void listPrinters(final PluginCall call) {
        try {
            UsbManager usbManager = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
            JSArray printers = new JSArray();
            if (usbManager != null) {
                HashMap<String, UsbDevice> devices = usbManager.getDeviceList();
                for (UsbDevice device : devices.values()) {
                    if (!isLikelyThermalPrinter(device)) continue;
                    JSObject item = new JSObject();
                    String prodName = device.getProductName();
                    String mfgName = device.getManufacturerName();
                    String display = (mfgName != null && !mfgName.isEmpty() ? mfgName + " " : "")
                            + (prodName != null && !prodName.isEmpty() ? prodName : device.getDeviceName());
                    item.put("name", device.getDeviceName());
                    item.put("displayName", display.trim());
                    item.put("portName", "USB OTG");
                    item.put("connectionType", "usb_otg");
                    item.put("vendorId", device.getVendorId());
                    item.put("productId", device.getProductId());
                    item.put("hasPermission", usbManager.hasPermission(device));
                    item.put("isDefault", false);
                    printers.put(item);
                }
            }
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("printers", printers);
            call.resolve(res);
        } catch (Exception ex) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("printers", new JSArray());
            err.put("error", ex.getMessage() != null ? ex.getMessage() : "Unable to list USB printers");
            call.resolve(err);
        }
    }

    @PluginMethod
    public void requestUsbPermission(final PluginCall call) {
        final String targetDeviceName = call.getString("deviceName", "");
        if (targetDeviceName == null || targetDeviceName.trim().isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("granted", false);
            err.put("error", "USB device name is required");
            call.resolve(err);
            return;
        }
        try {
            final UsbManager usbManager = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
            if (usbManager == null) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("granted", false);
                err.put("error", "Android UsbManager unavailable");
                call.resolve(err);
                return;
            }
            final UsbDevice device = usbManager.getDeviceList().get(targetDeviceName);
            if (device == null) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("granted", false);
                err.put("error", "USB printer not connected");
                call.resolve(err);
                return;
            }
            if (usbManager.hasPermission(device)) {
                JSObject ok = new JSObject();
                ok.put("ok", true);
                ok.put("granted", true);
                call.resolve(ok);
                return;
            }
            final AtomicBoolean resolved = new AtomicBoolean(false);
            final BroadcastReceiver receiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    if (!ACTION_USB_PERMISSION.equals(intent.getAction())) return;
                    if (!resolved.compareAndSet(false, true)) return;
                    try {
                        getContext().unregisterReceiver(this);
                    } catch (Exception ignored) {
                    }
                    boolean granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false);
                    JSObject res = new JSObject();
                    res.put("ok", true);
                    res.put("granted", granted);
                    call.resolve(res);
                }
            };
            IntentFilter filter = new IntentFilter(ACTION_USB_PERMISSION);
            if (Build.VERSION.SDK_INT >= 33) {
                getContext().registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                getContext().registerReceiver(receiver, filter);
            }
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                    ? PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
                    : PendingIntent.FLAG_UPDATE_CURRENT;
            Intent permIntent = new Intent(ACTION_USB_PERMISSION);
            permIntent.setPackage(getContext().getPackageName());
            PendingIntent pendingIntent = PendingIntent.getBroadcast(getContext(), 0, permIntent, flags);
            usbManager.requestPermission(device, pendingIntent);
        } catch (Exception ex) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("granted", false);
            err.put("error", ex.getMessage() != null ? ex.getMessage() : "USB permission request failed");
            call.resolve(err);
        }
    }

    @PluginMethod
    public void printRawEscPos(final PluginCall call) {
        final String targetDeviceName = call.getString("deviceName", "");
        final String bytesBase64 = call.getString("bytesBase64", "");
        if (targetDeviceName == null || targetDeviceName.trim().isEmpty() || bytesBase64 == null || bytesBase64.isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "USB device name and ESC/POS payload are required");
            call.resolve(err);
            return;
        }
        try {
            byte[] payload = Base64.decode(bytesBase64, Base64.DEFAULT);
            if (payload.length == 0 || payload.length > 8 * 1024 * 1024) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", "Invalid ESC/POS payload size");
                call.resolve(err);
                return;
            }
            UsbManager usbManager = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
            if (usbManager == null) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", "Android UsbManager unavailable");
                call.resolve(err);
                return;
            }
            UsbDevice device = usbManager.getDeviceList().get(targetDeviceName);
            if (device == null) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", "USB printer disconnected");
                call.resolve(err);
                return;
            }
            if (!usbManager.hasPermission(device)) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", "USB permission not granted for printer");
                call.resolve(err);
                return;
            }
            UsbInterface targetIntf = null;
            UsbEndpoint outEndpoint = null;
            for (int i = 0; i < device.getInterfaceCount(); i++) {
                UsbInterface intf = device.getInterface(i);
                if (intf == null) continue;
                for (int e = 0; e < intf.getEndpointCount(); e++) {
                    UsbEndpoint ep = intf.getEndpoint(e);
                    if (ep != null
                            && ep.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK
                            && ep.getDirection() == UsbConstants.USB_DIR_OUT) {
                        targetIntf = intf;
                        outEndpoint = ep;
                        break;
                    }
                }
                if (outEndpoint != null) break;
            }
            if (targetIntf == null || outEndpoint == null) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", "No compatible USB bulk-OUT printer endpoint found");
                call.resolve(err);
                return;
            }
            UsbDeviceConnection conn = usbManager.openDevice(device);
            if (conn == null) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", "Unable to open USB connection to printer");
                call.resolve(err);
                return;
            }
            try {
                if (!conn.claimInterface(targetIntf, true)) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", "Unable to claim USB printer interface");
                    call.resolve(err);
                    return;
                }
                int chunkSize = 4096;
                int offset = 0;
                while (offset < payload.length) {
                    int len = Math.min(chunkSize, payload.length - offset);
                    byte[] chunk = new byte[len];
                    System.arraycopy(payload, offset, chunk, 0, len);
                    int chunkOffset = 0;
                    while (chunkOffset < len) {
                        int remaining = len - chunkOffset;
                        byte[] pending = chunkOffset == 0 ? chunk : java.util.Arrays.copyOfRange(chunk, chunkOffset, len);
                        int written = conn.bulkTransfer(outEndpoint, pending, remaining, 5000);
                        if (written <= 0 || written > remaining) {
                            JSObject err = new JSObject();
                            err.put("ok", false);
                            err.put("error", "USB write stopped before the complete ESC/POS job was sent; check the cable and printer connection");
                            call.resolve(err);
                            return;
                        }
                        chunkOffset += written;
                    }
                    offset += len;
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("status", "raw_usb_sent");
                call.resolve(res);
            } finally {
                try {
                    conn.releaseInterface(targetIntf);
                } catch (Exception ignored) {
                }
                conn.close();
            }
        } catch (Exception ex) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", ex.getMessage() != null ? ex.getMessage() : "USB ESC/POS transfer failed");
            call.resolve(err);
        }
    }

        @PluginMethod
    public void printPdfDocument(final PluginCall call) {
        final String encoded = call.getString("pdfBase64", "");
        final String jobName = sanitizeJobName(call.getString("jobName", "TEJARTY-INVOICE"));
        final String format = call.getString("format", "thermal80");
        final int contentHeightMm = call.getInt("contentHeightMm",
                ("thermal80".equalsIgnoreCase(format) || "thermal58".equalsIgnoreCase(format)) ? 1000 : 297);
        if (encoded == null || encoded.isEmpty() || encoded.length() > 28 * 1024 * 1024) {
            JSObject err = new JSObject(); err.put("ok", false); err.put("error", "Invalid or oversized PDF payload"); call.resolve(err); return;
        }
        final byte[] pdf;
        try {
            pdf = Base64.decode(encoded, Base64.DEFAULT);
            if (pdf.length < 100 || pdf.length > 20 * 1024 * 1024 || pdf[0] != '%' || pdf[1] != 'P' || pdf[2] != 'D' || pdf[3] != 'F') {
                JSObject err = new JSObject(); err.put("ok", false); err.put("error", "PDF signature or size is invalid"); call.resolve(err); return;
            }
        } catch (Exception ex) {
            JSObject err = new JSObject(); err.put("ok", false); err.put("error", "Unable to decode PDF"); call.resolve(err); return;
        }
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            JSObject err = new JSObject(); err.put("ok", false); err.put("error", "Activity unavailable for PDF printing"); call.resolve(err); return;
        }
        activity.runOnUiThread(() -> {
            try {
                PrintManager manager = (PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
                if (manager == null) throw new IllegalStateException("Android PrintManager unavailable");
                PrintDocumentAdapter adapter = new PrintDocumentAdapter() {
                    @Override public void onLayout(PrintAttributes oldAttr, PrintAttributes newAttr, CancellationSignal signal, LayoutResultCallback callback, android.os.Bundle extras) {
                        if (signal.isCanceled()) { callback.onLayoutCancelled(); return; }
                        PrintDocumentInfo info = new PrintDocumentInfo.Builder(jobName + ".pdf").setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).setPageCount(1).build();
                        callback.onLayoutFinished(info, true);
                    }
                    @Override public void onWrite(android.print.PageRange[] pages, ParcelFileDescriptor destination, CancellationSignal signal, WriteResultCallback callback) {
                        if (signal.isCanceled()) { callback.onWriteCancelled(); return; }
                        try (FileOutputStream output = new FileOutputStream(destination.getFileDescriptor())) {
                            output.write(pdf); output.flush();
                            callback.onWriteFinished(new android.print.PageRange[] { android.print.PageRange.ALL_PAGES });
                        } catch (IOException ex) { callback.onWriteFailed(ex.getMessage()); }
                    }
                };
                PrintAttributes.Builder attrs = new PrintAttributes.Builder();
                int safeHeight = Math.max(80, Math.min(3000, contentHeightMm));
                int heightMils = (int) Math.round(safeHeight * 39.3701);
                if ("thermal58".equalsIgnoreCase(format)) attrs.setMediaSize(new PrintAttributes.MediaSize("ROLL_58_PDF", "58mm Thermal", 2283, heightMils));
                else if ("thermal80".equalsIgnoreCase(format)) attrs.setMediaSize(new PrintAttributes.MediaSize("ROLL_80_PDF", "80mm Thermal", 3150, heightMils));
                else attrs.setMediaSize(PrintAttributes.MediaSize.ISO_A4);
                attrs.setMinMargins(PrintAttributes.Margins.NO_MARGINS);
                PrintJob job = manager.print(jobName, adapter, attrs.build());
                JSObject result = new JSObject(); result.put("ok", job != null); result.put("status", job != null ? "os_dialog_dispatched" : "failed");
                if (job == null) result.put("error", "Android PDF print job could not be created");
                call.resolve(result);
            } catch (Exception ex) {
                JSObject err = new JSObject(); err.put("ok", false); err.put("error", ex.getMessage() != null ? ex.getMessage() : "Android PDF printing failed"); call.resolve(err);
            }
        });
    }

@PluginMethod
    public void printHtmlDocument(final PluginCall call) {
        final String html = call.getString("html", "");
        final String rawJobName = call.getString("jobName", "TEJARTY-INVOICE");
        final String format = call.getString("format", "a4");
        // Keep a long-roll fallback for thermal documents; 297mm is A4 and can clip invoices.
        final int defaultContentHeightMm =
                "thermal80".equalsIgnoreCase(format) || "thermal58".equalsIgnoreCase(format) ? 1000 : 297;
        final int contentHeightMm = call.getInt("contentHeightMm", defaultContentHeightMm);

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
                // The WebView is already measured to the physical roll width (302px for 80mm,
                // 219px for 58mm). Wide-viewport/overview scaling creates a 980px virtual page
                // and shrinks or clips thermal content differently across Android devices.
                settings.setLoadWithOverviewMode(false);
                settings.setUseWideViewPort(false);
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
                        int safeHeightMm = Math.max(80, Math.min(3000, contentHeightMm));
                        int heightMils = (int) Math.round(safeHeightMm * 39.3701);
                        if ("thermal58".equalsIgnoreCase(format)) {
                            attrBuilder.setMediaSize(
                                    new PrintAttributes.MediaSize("ROLL_58", "58mm Thermal", 2283, heightMils)
                            );
                        } else if ("thermal80".equalsIgnoreCase(format)) {
                            attrBuilder.setMediaSize(
                                    new PrintAttributes.MediaSize("ROLL_80", "80mm Thermal (XP-Q805K)", 3150, heightMils)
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
