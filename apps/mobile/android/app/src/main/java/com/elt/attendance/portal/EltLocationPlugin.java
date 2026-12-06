// PURPOSE: Give the portal one fresh, honestly labelled GPS/network fix for field attendance.
package com.elt.attendance.portal;

import android.Manifest;
import android.content.Context;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(
    name = "EltLocation",
    permissions = @Permission(alias = "location", strings = {Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION})
)
public class EltLocationPlugin extends Plugin {
    private static final long TIMEOUT_MS = 20_000;

    @PluginMethod
    public void current(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "afterPermission");
            return;
        }
        fix(call);
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) call.reject("permission_denied");
        else fix(call);
    }

    private void fix(PluginCall call) {
        LocationManager lm = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        String provider;
        if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) provider = LocationManager.GPS_PROVIDER;
        else if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) provider = LocationManager.NETWORK_PROVIDER;
        else { call.reject("location_off"); return; }

        Handler main = new Handler(Looper.getMainLooper());
        AtomicBoolean done = new AtomicBoolean(false);
        CancellationSignal cancel = new CancellationSignal();
        Runnable timeout = () -> {
            if (done.compareAndSet(false, true)) { cancel.cancel(); call.reject("location_timeout"); }
        };
        main.postDelayed(timeout, TIMEOUT_MS);

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                lm.getCurrentLocation(provider, cancel, getContext().getMainExecutor(), loc -> deliver(call, loc, done, main, timeout));
            } else {
                lm.requestSingleUpdate(provider, loc -> deliver(call, loc, done, main, timeout), Looper.getMainLooper());
            }
        } catch (SecurityException e) {
            if (done.compareAndSet(false, true)) { main.removeCallbacks(timeout); call.reject("permission_denied"); }
        }
    }

    private void deliver(PluginCall call, Location loc, AtomicBoolean done, Handler main, Runnable timeout) {
        if (!done.compareAndSet(false, true)) return;
        main.removeCallbacks(timeout);
        if (loc == null) { call.reject("location_timeout"); return; }
        // minSdk is 24, so java.time (API 26) is unavailable.
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        iso.setTimeZone(TimeZone.getTimeZone("UTC"));
        JSObject out = new JSObject();
        out.put("latitude", loc.getLatitude());
        out.put("longitude", loc.getLongitude());
        out.put("accuracyM", loc.getAccuracy());
        out.put("fixAt", iso.format(new Date(loc.getTime())));
        out.put("mock", Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? loc.isMock() : loc.isFromMockProvider());
        call.resolve(out);
    }
}
