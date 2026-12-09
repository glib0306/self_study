package com.selfstudy.learningexplorer;

import android.app.Application;

import androidx.appcompat.app.AppCompatDelegate;

import com.selfstudy.learningexplorer.data.Store;
import com.selfstudy.learningexplorer.ui.T;

/** Application start-up: opens the local store and applies language and theme settings. */
public final class App extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        Store store = Store.get(this);
        T.init(this);
        // Temporary playback copies from a previous run are removed.
        com.selfstudy.learningexplorer.ui.Media.clearTemp(this);
        applyTheme(store.settings().theme);
    }

    public static void applyTheme(String theme) {
        AppCompatDelegate.setDefaultNightMode("dark".equals(theme) ? AppCompatDelegate.MODE_NIGHT_YES
            : "system".equals(theme) ? AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM : AppCompatDelegate.MODE_NIGHT_NO);
    }
}
