package com.selfstudy.learningexplorer.core;

/**
 * Password hashing with scrypt, stored as "scrypt$N$r$p$saltB64$hashB64" (the
 * same format as the Windows Learning Browser). Passwords are never stored.
 */
public final class Passwords {
    private static final int N = 16384;
    private static final int R = 8;
    private static final int P = 1;
    private static final int LEN = 32;

    private Passwords() {}

    /** 6-128 characters with at least one ASCII letter and one digit. */
    public static String validate(String password) throws UserException {
        if (password == null || password.length() < 6 || password.length() > 128) throw new UserException("The password must be 6-128 characters.");
        boolean letter = false;
        boolean digit = false;
        for (int i = 0; i < password.length(); i++) {
            char c = password.charAt(i);
            if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) letter = true;
            if (c >= '0' && c <= '9') digit = true;
        }
        if (!letter || !digit) throw new UserException("The password must contain letters and digits.");
        return password;
    }

    public static String hash(String password) {
        byte[] salt = Bytes.random(16);
        byte[] h = Scrypt.derive(Bytes.utf8(password), salt, N, R, P, LEN);
        return "scrypt$" + N + "$" + R + "$" + P + "$" + Bytes.base64(salt) + "$" + Bytes.base64(h);
    }

    public static boolean verify(String password, String stored) {
        if (stored == null) return false;
        String[] p = stored.split("\\$");
        if (p.length != 6 || !"scrypt".equals(p[0])) return false;
        try {
            int n = Integer.parseInt(p[1]);
            int r = Integer.parseInt(p[2]);
            int pp = Integer.parseInt(p[3]);
            if (n > 1 << 20 || r > 32 || pp > 16) return false;
            byte[] expected = Bytes.fromBase64(p[5]);
            byte[] got = Scrypt.derive(Bytes.utf8(password), Bytes.fromBase64(p[4]), n, r, pp, expected.length);
            return Bytes.equal(expected, got);
        } catch (RuntimeException e) {
            return false;
        }
    }
}
