package com.selfstudy.learningexplorer.data;

import android.content.ContentValues;

/** A student account on this device (no secrets). */
public final class Student {
    public final String id;
    public final String username;
    public final String displayName;
    public final boolean hasFace;
    public final String faceConsentAt;
    public final String createdAt;
    public final String lastLoginAt;

    Student(ContentValues r) {
        id = r.getAsString("id");
        username = r.getAsString("username");
        displayName = r.getAsString("display_name");
        hasFace = r.getAsString("face_template") != null;
        faceConsentAt = r.getAsString("face_consent_at");
        createdAt = r.getAsString("created_at");
        lastLoginAt = r.getAsString("last_login_at");
    }

    /** Two-letter initials for the avatar. */
    public String initials() {
        String[] parts = displayName.trim().split("\\s+");
        String a = parts.length > 0 && !parts[0].isEmpty() ? parts[0].substring(0, 1) : "?";
        String b = parts.length > 1 ? parts[parts.length - 1].substring(0, 1) : "";
        return (a + b).toUpperCase();
    }
}
