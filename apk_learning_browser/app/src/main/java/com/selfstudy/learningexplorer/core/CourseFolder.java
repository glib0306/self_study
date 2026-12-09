package com.selfstudy.learningexplorer.core;

import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * The "walbong" course folder at the root of the phone's shared storage
 * ("Internal storage/walbong", /sdcard/walbong), where students copy the .pau
 * course files and the .slspstatus license status files they receive, and
 * where the app writes its .slspsync synchronisation files. This class only
 * filters and orders the folder's entries; how the folder is read and
 * written (file path or a granted document tree) depends on the Android
 * version, see ui.CourseFolderSource.
 */
public final class CourseFolder {
    public static final String NAME = "walbong";

    private CourseFolder() {}

    /** One course file in the folder. {@code location} is a file path or a content:// document URI. */
    public static final class Entry {
        public final String name;
        public final long size;
        public final long modified;
        public final String location;

        public Entry(String name, long size, long modified, String location) {
            this.name = name;
            this.size = size;
            this.modified = modified;
            this.location = location;
        }
    }

    /** A visible course package file name: "*.pau" in any letter case, not hidden (".name"). */
    public static boolean isPackageName(String name) {
        if (name == null || name.startsWith(".")) return false;
        String n = name.toLowerCase(Locale.ROOT);
        return n.length() > 4 && n.endsWith(".pau");
    }

    /** Which file names a listing shows. */
    public interface NameFilter {
        boolean accept(String name);
    }

    /**
     * The course files directly in {@code dir} (no sub-folders, no hidden files),
     * newest first. Returns null when the folder does not exist or cannot be read.
     */
    public static List<Entry> scan(File dir) {
        return scan(dir, CourseFolder::isPackageName);
    }

    /** Like {@link #scan(File)} for the files {@code filter} accepts (it must reject hidden names). */
    public static List<Entry> scan(File dir, NameFilter filter) {
        if (dir == null || !dir.isDirectory()) return null;
        File[] files = dir.listFiles();
        if (files == null) return null;
        List<Entry> out = new ArrayList<>();
        for (File f : files) {
            if (!f.isFile() || f.isHidden() || !filter.accept(f.getName())) continue;
            out.add(new Entry(f.getName(), f.length(), f.lastModified(), f.getAbsolutePath()));
        }
        sort(out);
        return out;
    }

    /** Newest first; equal times by name. */
    public static void sort(List<Entry> entries) {
        Collections.sort(entries, (a, b) -> a.modified != b.modified ? (a.modified < b.modified ? 1 : -1) : a.name.compareToIgnoreCase(b.name));
    }
}
