package com.selfstudy.learningexplorer.data;

import android.annotation.TargetApi;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.KeyPairGeneratorSpec;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;

import com.selfstudy.learningexplorer.core.AesGcm;
import com.selfstudy.learningexplorer.core.Bytes;

import java.math.BigInteger;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.util.Calendar;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.security.auth.x500.X500Principal;

/**
 * Protects small secrets at rest (SRS 7.3 "secure local storage"): course
 * content keys and face templates.
 *
 *  - Android 6.0+: AES-256-GCM key held in the Android Keystore (it never leaves it).
 *  - Android 4.3-5.1: a random AES key wrapped by an RSA key pair in the
 *    Android Keystore, kept in private preferences.
 *  - Android 4.1-4.2 (no app keystore): a random AES key in the app's private
 *    storage, protected only by the Android app sandbox; {@link #level()}
 *    reports this so the app can disclose it.
 *
 * Protected values are "v1:" + Base64(iv || ciphertext || tag).
 */
public final class SecretBox {
    private static final String ALIAS = "learning-explorer-secrets";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String PREFS = "secret-box";
    private static final byte[] AAD = Bytes.utf8("learning-explorer/secret-box/1");

    public enum Level { KEYSTORE, KEYSTORE_WRAPPED, SANDBOX }

    private final Context context;
    private byte[] softKey;
    private SecretKey keystoreKey;

    public SecretBox(Context context) {
        this.context = context.getApplicationContext();
    }

    public Level level() {
        if (Build.VERSION.SDK_INT >= 23) return Level.KEYSTORE;
        if (Build.VERSION.SDK_INT >= 18) return Level.KEYSTORE_WRAPPED;
        return Level.SANDBOX;
    }

    public synchronized String protect(byte[] plain) {
        try {
            if (Build.VERSION.SDK_INT >= 23) return "v1:" + Bytes.base64(keystoreEncrypt(plain));
            return "v1:" + Bytes.base64(AesGcm.encrypt(plain, softKey(), AAD));
        } catch (Exception e) {
            throw new IllegalStateException("Secure storage is not available on this device.", e);
        }
    }

    public synchronized byte[] unprotect(String stored) {
        if (stored == null || !stored.startsWith("v1:")) throw new IllegalStateException("Unknown protected value.");
        byte[] data = Bytes.fromBase64(stored.substring(3));
        try {
            if (Build.VERSION.SDK_INT >= 23) return keystoreDecrypt(data);
            return AesGcm.decrypt(data, softKey(), AAD);
        } catch (Exception e) {
            throw new IllegalStateException("A protected value could not be read (the device's secure storage changed).", e);
        }
    }

    @TargetApi(23)
    private byte[] keystoreEncrypt(byte[] plain) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, keystoreKey());
        c.updateAAD(AAD);
        byte[] body = c.doFinal(plain);
        return Bytes.concat(c.getIV(), body);
    }

    @TargetApi(23)
    private byte[] keystoreDecrypt(byte[] data) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, keystoreKey(), new javax.crypto.spec.GCMParameterSpec(128, data, 0, 12));
        c.updateAAD(AAD);
        return c.doFinal(data, 12, data.length - 12);
    }

    @TargetApi(23)
    private SecretKey keystoreKey() throws Exception {
        if (keystoreKey != null) return keystoreKey;
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        if (!ks.containsAlias(ALIAS)) {
            KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
            g.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
            g.generateKey();
        }
        keystoreKey = (SecretKey) ks.getKey(ALIAS, null);
        return keystoreKey;
    }

    /** AES key for Android 4.1-5.1, wrapped with a keystore RSA key where available (4.3+). */
    private byte[] softKey() throws Exception {
        if (softKey != null) return softKey;
        SharedPreferences p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String stored = p.getString("key", null);
        boolean wrap = Build.VERSION.SDK_INT >= 18;
        if (stored != null) {
            byte[] raw = Bytes.fromBase64(stored);
            softKey = wrap ? rsa(Cipher.DECRYPT_MODE, raw) : raw;
            return softKey;
        }
        byte[] key = Bytes.random(32);
        p.edit().putString("key", Bytes.base64(wrap ? rsa(Cipher.ENCRYPT_MODE, key) : key)).commit();
        softKey = key;
        return softKey;
    }

    @SuppressWarnings("deprecation")
    @TargetApi(18)
    private byte[] rsa(int mode, byte[] data) throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        if (!ks.containsAlias(ALIAS)) {
            Calendar start = Calendar.getInstance();
            Calendar end = Calendar.getInstance();
            end.add(Calendar.YEAR, 30);
            KeyPairGenerator g = KeyPairGenerator.getInstance("RSA", KEYSTORE);
            g.initialize(new KeyPairGeneratorSpec.Builder(context).setAlias(ALIAS).setSubject(new X500Principal("CN=Learning Explorer"))
                .setSerialNumber(BigInteger.ONE).setStartDate(start.getTime()).setEndDate(end.getTime()).build());
            g.generateKeyPair();
        }
        KeyStore.PrivateKeyEntry e = (KeyStore.PrivateKeyEntry) ks.getEntry(ALIAS, null);
        Cipher c = Cipher.getInstance("RSA/ECB/PKCS1Padding");
        if (mode == Cipher.ENCRYPT_MODE) c.init(mode, e.getCertificate().getPublicKey());
        else c.init(mode, e.getPrivateKey());
        return c.doFinal(data);
    }
}
