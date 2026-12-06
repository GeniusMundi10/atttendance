// PURPOSE: Host the Capacitor web view and register the EltLocation plugin.
package com.elt.attendance.portal;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(EltLocationPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
