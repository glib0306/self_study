package com.selfstudy.learningexplorer.ui;

import android.content.Intent;
import android.os.Bundle;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;

import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.data.Store;
import com.selfstudy.learningexplorer.data.Student;

import java.util.List;

/**
 * Student identification and sign-in (SRS 6.2, 7.2): password or face
 * recognition, and registration of a student account on this device.
 */
public final class LoginActivity extends AppCompatActivity {
    private static final int REQ_FACE_LOGIN = 1;
    private static final String STATE_REGISTER = "register";

    private Store store;
    private boolean register;
    private boolean setupFaceAfterLogin;
    private List<Student> accounts;
    private EditText username;
    private EditText password;
    private EditText confirm;
    private EditText displayName;
    private TextView error;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = Store.get(this);
        if (store.student() != null) {
            openMain(false);
            return;
        }
        View root = Ui.inflate(this, R.layout.activity_login, null);
        setContentView(root);
        username = findViewById(R.id.username);
        password = findViewById(R.id.password);
        confirm = findViewById(R.id.confirm);
        displayName = findViewById(R.id.displayName);
        error = findViewById(R.id.error);
        ((TextView) findViewById(R.id.deviceId)).setText(T.t("Device ID") + ": " + store.displayDeviceId());
        findViewById(R.id.submit).setOnClickListener(v -> submit());
        findViewById(R.id.switchMode).setOnClickListener(v -> setMode(!register));
        findViewById(R.id.face).setOnClickListener(v -> faceSignIn());
        // Keyboard: Next moves on, Done on the last field signs in / creates the account.
        TextView.OnEditorActionListener go = (v, action, event) -> {
            boolean last = (v.getImeOptions() & EditorInfo.IME_MASK_ACTION) == EditorInfo.IME_ACTION_DONE;
            if (action == EditorInfo.IME_ACTION_DONE || (last && event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER && event.getAction() == KeyEvent.ACTION_DOWN)) {
                submit();
                return true;
            }
            return false;
        };
        password.setOnEditorActionListener(go);
        confirm.setOnEditorActionListener(go);
        accounts = store.accounts.list();
        // The chosen mode survives a rotation (the typed text is restored by the fields themselves).
        setMode(saved != null ? saved.getBoolean(STATE_REGISTER, accounts.isEmpty()) : accounts.isEmpty());
        String notice = store.library.takeInterruptedNotice();
        if (notice != null) Ui.info(this, "Import", T.t(notice));
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putBoolean(STATE_REGISTER, register);
    }

    private void setMode(boolean reg) {
        register = reg;
        // Signing in ends at the password; registering continues to "Confirm password".
        password.setImeOptions(reg ? EditorInfo.IME_ACTION_NEXT : EditorInfo.IME_ACTION_DONE);
        setupFaceAfterLogin = false;
        boolean face = store.settings().faceLoginEnabled;
        ((TextView) findViewById(R.id.title)).setText(T.t(reg ? "Create student account" : "Student sign-in"));
        findViewById(R.id.nameLayout).setVisibility(reg ? View.VISIBLE : View.GONE);
        findViewById(R.id.confirmLayout).setVisibility(reg ? View.VISIBLE : View.GONE);
        findViewById(R.id.registerHint).setVisibility(reg ? View.VISIBLE : View.GONE);
        findViewById(R.id.setupFace).setVisibility(reg && face ? View.VISIBLE : View.GONE);
        findViewById(R.id.faceHint).setVisibility(View.GONE);
        findViewById(R.id.face).setVisibility(!reg && face && !accounts.isEmpty() ? View.VISIBLE : View.GONE);
        findViewById(R.id.accountsScroll).setVisibility(!reg && !accounts.isEmpty() ? View.VISIBLE : View.GONE);
        ((TextView) findViewById(R.id.submit)).setText(T.t(reg ? "Create account" : "Sign in"));
        TextView sw = findViewById(R.id.switchMode);
        sw.setText(T.t(reg ? "Already registered? Sign in" : "New student? Create an account"));
        sw.setVisibility(reg && accounts.isEmpty() ? View.GONE : View.VISIBLE);
        error.setText("");
        if (!reg && !accounts.isEmpty() && username.getText().length() == 0) username.setText(accounts.get(0).username);
        renderAccounts();
    }

    private void renderAccounts() {
        LinearLayout box = findViewById(R.id.accounts);
        box.removeAllViews();
        String current = username.getText().toString().trim();
        for (int i = 0; i < accounts.size() && i < 8; i++) {
            final Student a = accounts.get(i);
            LinearLayout chip = new LinearLayout(this);
            chip.setOrientation(LinearLayout.HORIZONTAL);
            chip.setGravity(Gravity.CENTER_VERTICAL);
            int p = Ui.dp(this, 8);
            chip.setPadding(p, Ui.dp(this, 5), Ui.dp(this, 12), Ui.dp(this, 5));
            boolean active = a.username.equalsIgnoreCase(current);
            chip.setBackground(Ui.rounded(Ui.color(this, active ? R.color.tintBlue : R.color.surfaceAlt), Ui.dp(this, 20)));
            TextView av = Ui.text(this, a.initials(), 12, Ui.color(this, R.color.primary), true);
            av.setGravity(Gravity.CENTER);
            av.setBackground(Ui.rounded(0xFFFFFFFF, Ui.dp(this, 14)));
            chip.addView(av, new LinearLayout.LayoutParams(Ui.dp(this, 28), Ui.dp(this, 28)));
            TextView name = Ui.text(this, a.displayName, 14, Ui.color(this, R.color.textPrimary), active);
            name.setPadding(Ui.dp(this, 8), 0, 0, 0);
            chip.addView(name);
            if (a.hasFace) {
                ImageView f = new ImageView(this);
                f.setImageResource(R.drawable.ic_scan_face);
                Ui.tint(f, Ui.color(this, R.color.primary));
                chip.addView(f, Ui.lpMargins(this, Ui.dp(this, 16), Ui.dp(this, 16), 6, 0, 0, 0));
            }
            chip.setOnClickListener(v -> {
                username.setText(a.username);
                setupFaceAfterLogin = false;
                findViewById(R.id.faceHint).setVisibility(View.GONE);
                renderAccounts();
                password.requestFocus();
            });
            box.addView(chip, Ui.lpMargins(this, LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT, 0, 0, 8, 0));
        }
    }

    private Student selected() {
        String u = username.getText().toString().trim();
        for (Student a : accounts) if (a.username.equalsIgnoreCase(u)) return a;
        return null;
    }

    private void submit() {
        // Already signing in (the keyboard's Done can arrive while the button is disabled).
        if (!findViewById(R.id.submit).isEnabled()) return;
        error.setText("");
        final String u = username.getText().toString().trim();
        final String pw = password.getText().toString();
        if (u.isEmpty() || pw.isEmpty()) {
            error.setText(T.t("Enter your username and password."));
            return;
        }
        if (register && !pw.equals(confirm.getText().toString())) {
            error.setText(T.t("The passwords do not match."));
            return;
        }
        final String name = displayName.getText().toString();
        final boolean wantFace = register ? ((CheckBox) findViewById(R.id.setupFace)).isChecked() : setupFaceAfterLogin;
        findViewById(R.id.submit).setEnabled(false);
        Ui.Task<Student> task = register ? () -> store.accounts.register(u, name, pw) : () -> store.accounts.login(u, pw);
        Ui.run(this, () -> {
            try {
                return task.run();
            } finally {
                Ui.post(() -> findViewById(R.id.submit).setEnabled(true));
            }
        }, s -> openMain(wantFace && !s.hasFace && store.settings().faceLoginEnabled));
        password.setText("");
    }

    private void faceSignIn() {
        error.setText("");
        Student s = selected();
        boolean anyFace = false;
        for (Student a : accounts) anyFace |= a.hasFace;
        if ((s != null && s.hasFace) || (s == null && anyFace)) {
            Intent i = new Intent(this, FaceActivity.class).putExtra(FaceActivity.EXTRA_MODE, FaceActivity.MODE_LOGIN);
            if (s != null) i.putExtra(FaceActivity.EXTRA_USERNAME, s.username);
            startActivityForResult(i, REQ_FACE_LOGIN);
        } else {
            // No template yet: the face is set up after one password sign-in.
            setupFaceAfterLogin = true;
            findViewById(R.id.faceHint).setVisibility(View.VISIBLE);
            password.requestFocus();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FACE_LOGIN && resultCode == RESULT_OK && store.student() != null) openMain(false);
    }

    private void openMain(boolean enrollFace) {
        Intent i = new Intent(this, MainActivity.class);
        if (getIntent() != null && getIntent().getData() != null) i.setData(getIntent().getData());
        i.putExtra(MainActivity.EXTRA_ENROLL_FACE, enrollFace);
        startActivity(i);
        finish();
    }
}
