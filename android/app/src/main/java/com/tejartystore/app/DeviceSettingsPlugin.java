package com.tejartystore.app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.Uri;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.location.LocationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.Locale;

@CapacitorPlugin(
    name = "DeviceSettings",
    permissions = {
        @Permission(
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            },
            alias = "location"
        )
    }
)
public class DeviceSettingsPlugin extends Plugin {
    private static final String PREFS_NAME = "awlad_selim_device_flags_v1";
    private static final String KEY_ASKED_LOCATION = "has_asked_location_v1";

    private SharedPreferences getFlagsPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private boolean isLocationServicesEnabled(Context ctx) {
        try {
            LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
            return lm != null && LocationManagerCompat.isLocationEnabled(lm);
        } catch (Exception ignored) {
            return true;
        }
    }

    private JSObject buildLocationDiagnosticsPayload() {
        Context ctx = getContext();
        Activity activity = getActivity();

        boolean fineGranted =
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED;
        boolean coarseGranted =
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED;
        boolean granted = fineGranted || coarseGranted;
        boolean approximateOnly = !fineGranted && coarseGranted;
        boolean locationServicesEnabled = isLocationServicesEnabled(ctx);

        boolean shouldShowRationale = false;
        if (activity != null) {
            shouldShowRationale =
                ActivityCompat.shouldShowRequestPermissionRationale(
                    activity,
                    Manifest.permission.ACCESS_FINE_LOCATION
                ) ||
                ActivityCompat.shouldShowRequestPermissionRationale(
                    activity,
                    Manifest.permission.ACCESS_COARSE_LOCATION
                );
        }

        boolean hasAskedBefore = getFlagsPrefs().getBoolean(KEY_ASKED_LOCATION, false);
        boolean permanentlyDenied = hasAskedBefore && !granted && !shouldShowRationale;

        JSObject out = new JSObject();
        out.put("fineGranted", fineGranted);
        out.put("coarseGranted", coarseGranted);
        out.put("granted", granted);
        out.put("approximateOnly", approximateOnly);
        out.put("locationServicesEnabled", locationServicesEnabled);
        out.put("shouldShowRationale", shouldShowRationale);
        out.put("hasAskedBefore", hasAskedBefore);
        out.put("permanentlyDenied", permanentlyDenied);
        return out;
    }

    @PluginMethod
    public void getLocationDiagnostics(PluginCall call) {
        call.resolve(buildLocationDiagnosticsPayload());
    }

    @PluginMethod
    public void requestLocationPermission(PluginCall call) {
        getFlagsPrefs().edit().putBoolean(KEY_ASKED_LOCATION, true).apply();
        JSObject current = buildLocationDiagnosticsPayload();
        if (current.optBoolean("granted", false)) {
            call.resolve(current);
            return;
        }
        requestPermissionForAlias("location", call, "locationPermsCallback");
    }

    @PermissionCallback
    private void locationPermsCallback(PluginCall call) {
        if (call == null) return;
        call.resolve(buildLocationDiagnosticsPayload());
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Context ctx = getContext();
        try {
            Intent intent = new Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", ctx.getPackageName(), null)
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            JSObject res = new JSObject();
            res.put("opened", true);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Unable to open app settings: " + e.getMessage());
        }
    }

    @PluginMethod
    public void openLocationSettings(PluginCall call) {
        Context ctx = getContext();
        try {
            Intent intent = new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            JSObject res = new JSObject();
            res.put("opened", true);
            call.resolve(res);
        } catch (ActivityNotFoundException e) {
            try {
                Intent fallback = new Intent(Settings.ACTION_SETTINGS);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(fallback);
                JSObject res = new JSObject();
                res.put("opened", true);
                call.resolve(res);
            } catch (Exception inner) {
                call.reject("Unable to open device location settings: " + inner.getMessage());
            }
        } catch (Exception e) {
            call.reject("Unable to open device location settings: " + e.getMessage());
        }
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String rawUrl = call.getString("url", "");
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("Missing external URL");
            return;
        }

        Uri uri;
        try {
            uri = Uri.parse(rawUrl.trim());
        } catch (Exception e) {
            call.reject("Invalid external URL");
            return;
        }

        String scheme = uri.getScheme() != null ? uri.getScheme().trim().toLowerCase(Locale.ROOT) : "";
        boolean allowed =
            "https".equals(scheme) ||
            "geo".equals(scheme) ||
            "tel".equals(scheme) ||
            "mailto".equals(scheme) ||
            ("http".equals(scheme) && LanTransportGuard.isLocalOrLanHost(uri.getHost()));

        if (!allowed) {
            call.reject("Blocked unsafe external URL scheme");
            return;
        }

        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject res = new JSObject();
            res.put("opened", true);
            call.resolve(res);
        } catch (ActivityNotFoundException e) {
            call.reject("No application installed to handle URL: " + rawUrl);
        } catch (Exception e) {
            call.reject("Failed to launch external URL: " + e.getMessage());
        }
    }
}
