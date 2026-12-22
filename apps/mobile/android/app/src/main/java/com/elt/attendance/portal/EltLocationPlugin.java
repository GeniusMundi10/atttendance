// PURPOSE: Give the portal one fresh, honestly labelled GPS/network fix for field attendance.
package com.elt.attendance.portal;

import android.Manifest;
import android.content.Context;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import androidx.core.util.Consumer;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

@CapacitorPlugin(
    name = "EltLocation",
    permissions = @Permission(alias = "location", strings = {Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION})
)
public class EltLocationPlugin extends Plugin {
    private static final long TIMEOUT_MS = 20_000;
    /** A fix this close is used at once; a rougher one only if nothing better comes before the timeout. */
    private static final float GOOD_M = 100;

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
        new Handler(Looper.getMainLooper()).post(() -> ask(call));
    }

    /** Asks every enabled source at once: GPS alone rarely gets a fix indoors. Runs, and is answered, on the main thread. */
    private void ask(PluginCall call) {
        LocationManager lm = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        List<String> providers = new ArrayList<>();
        for (String name : new String[] {"fused", LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER})
            if (lm.getAllProviders().contains(name) && lm.isProviderEnabled(name)) providers.add(name);
        if (!providers.contains(LocationManager.GPS_PROVIDER) && !providers.contains(LocationManager.NETWORK_PROVIDER)) { call.reject("location_off"); return; }

        Handler main = new Handler(Looper.getMainLooper());
        CancellationSignal cancel = new CancellationSignal();
        List<LocationListener> listeners = new ArrayList<>();
        Location[] best = {null};
        boolean[] done = {false};
        int[] waiting = {providers.size()};
        Runnable finish = () -> {
            if (done[0]) return;
            done[0] = true;
            main.removeCallbacksAndMessages(null);
            cancel.cancel();
            for (LocationListener listener : listeners) lm.removeUpdates(listener);
            if (best[0] == null) call.reject("location_timeout"); else deliver(call, best[0]);
        };
        Consumer<Location> answer = loc -> {
            if (done[0]) return;
            waiting[0]--;
            if (loc != null && (best[0] == null || loc.getAccuracy() < best[0].getAccuracy())) best[0] = loc;
            if (waiting[0] == 0 || (best[0] != null && best[0].getAccuracy() <= GOOD_M)) finish.run();
        };
        main.postDelayed(finish, TIMEOUT_MS);

        try {
            for (String provider : providers) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    lm.getCurrentLocation(provider, cancel, getContext().getMainExecutor(), answer::accept);
                } else {
                    // Not a lambda: before Android 11 the listener's other methods are abstract.
                    LocationListener listener = new LocationListener() {
                        @Override public void onLocationChanged(Location loc) { answer.accept(loc); }
                        @Override public void onStatusChanged(String name, int status, Bundle extras) {}
                        @Override public void onProviderEnabled(String name) {}
                        @Override public void onProviderDisabled(String name) {}
                    };
                    listeners.add(listener);
                    lm.requestSingleUpdate(provider, listener, Looper.getMainLooper());
                }
            }
        } catch (SecurityException e) {
            if (!done[0]) { done[0] = true; main.removeCallbacksAndMessages(null); cancel.cancel(); call.reject("permission_denied"); }
        }
    }

    private void deliver(PluginCall call, Location loc) {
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
