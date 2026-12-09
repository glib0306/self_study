package com.selfstudy.learningexplorer.core;

import java.util.Locale;

/**
 * Privacy-conscious device identifier (SRS 6.5, 8.2): "HW-" + the first 12 hex
 * digits of SHA-256("slsp-machine|" + seed), the same derivation as the Windows
 * Learning Browser. On Android the seed is Settings.Secure.ANDROID_ID, which
 * is unique per app signing key and user on Android 8.0+, and cannot be
 * reversed from the identifier.
 */
public final class DeviceId {
    private DeviceId() {}

    public static String fromSeed(String seed) {
        return "HW-" + Bytes.sha256Hex(Bytes.utf8("slsp-machine|" + seed)).substring(0, 12).toUpperCase(Locale.ROOT);
    }
}
