package com.selfstudy.learningexplorer.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.FileOutputStream;
import java.util.ArrayList;
import java.util.List;

/** The "walbong" course folder scan: which entries are offered for import, and in what order. */
public class CourseFolderTest {
    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private static File file(File dir, String name, int bytes, long modified) throws Exception {
        File f = new File(dir, name);
        try (FileOutputStream out = new FileOutputStream(f)) {
            out.write(new byte[bytes]);
        }
        assertTrue(f.setLastModified(modified));
        return f;
    }

    @Test
    public void packageNames() {
        assertTrue(CourseFolder.isPackageName("course.pau"));
        assertTrue(CourseFolder.isPackageName("Physics 1.PAU"));
        assertTrue(CourseFolder.isPackageName("x.Pau"));
        assertFalse(CourseFolder.isPackageName(".pau"));
        assertFalse(CourseFolder.isPackageName(".hidden.pau"));
        assertFalse(CourseFolder.isPackageName("course.pau.part"));
        assertFalse(CourseFolder.isPackageName("course.paukey"));
        assertFalse(CourseFolder.isPackageName("course.zip"));
        assertFalse(CourseFolder.isPackageName(null));
    }

    @Test
    public void scanKeepsOnlyVisiblePackageFilesNewestFirst() throws Exception {
        File dir = tmp.newFolder(CourseFolder.NAME);
        file(dir, "old.pau", 10, 1_000_000_000_000L);
        file(dir, "NEW.PAU", 20, 1_700_000_000_000L);
        file(dir, "notes.txt", 5, 1_700_000_000_000L);
        file(dir, "course.paukey", 5, 1_700_000_000_000L);
        file(dir, ".secret.pau", 5, 1_700_000_000_000L);
        assertTrue(new File(dir, "folder.pau").mkdir());
        List<CourseFolder.Entry> e = CourseFolder.scan(dir);
        List<String> names = new ArrayList<>();
        for (CourseFolder.Entry x : e) names.add(x.name);
        assertEquals("[NEW.PAU, old.pau]", names.toString());
        assertEquals(20, e.get(0).size);
        assertEquals(new File(dir, "NEW.PAU").getAbsolutePath(), e.get(0).location);
    }

    @Test
    public void sameTimeSortsByName() throws Exception {
        File dir = tmp.newFolder("same");
        file(dir, "b.pau", 1, 1_600_000_000_000L);
        file(dir, "A.pau", 1, 1_600_000_000_000L);
        List<CourseFolder.Entry> e = CourseFolder.scan(dir);
        assertEquals("A.pau", e.get(0).name);
        assertEquals("b.pau", e.get(1).name);
    }

    @Test
    public void emptyAndMissingFolders() throws Exception {
        assertTrue(CourseFolder.scan(tmp.newFolder("empty")).isEmpty());
        assertNull(CourseFolder.scan(new File(tmp.getRoot(), "missing")));
        assertNull(CourseFolder.scan(tmp.newFile("plain.pau")));
        assertNull(CourseFolder.scan(null));
    }
}
