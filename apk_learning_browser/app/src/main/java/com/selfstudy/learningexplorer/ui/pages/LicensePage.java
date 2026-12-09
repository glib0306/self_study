package com.selfstudy.learningexplorer.ui.pages;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;

import androidx.appcompat.app.AlertDialog;

import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.core.Bytes;
import com.selfstudy.learningexplorer.core.LicenseToken;
import com.selfstudy.learningexplorer.core.UserException;
import com.selfstudy.learningexplorer.data.Library;
import com.selfstudy.learningexplorer.data.Licenses;
import com.selfstudy.learningexplorer.ui.Qr;
import com.selfstudy.learningexplorer.ui.ScanActivity;
import com.selfstudy.learningexplorer.ui.T;
import com.selfstudy.learningexplorer.ui.Ui;

import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * License (QR) (SRS 6.5, 6.6): license status of each course, activation from
 * a license QR code (QR-only version 2 licenses; older version 1 licenses also
 * need the separately delivered license number), the QR
 * purchase request with this device's ID, and verification.
 */
public final class LicensePage extends Page {
    public static final String ARG_COURSE = "courseId";
    public static final String ARG_TAB = "tab";
    private static final int REQ_SCAN = 51;
    private static final int REQ_IMAGE = 52;
    private static final int REQ_SAVE_REQUEST = 53;

    private String tab = "activate";
    private String courseId;
    private String token = "";
    private String number = "";
    private String pendingRequestFile;
    private Runnable describeLater;
    private TextView inspectView;
    private LinearLayout numberBox;

    @Override
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        Bundle a = getArguments();
        if (a != null) {
            courseId = a.getString(ARG_COURSE);
            if (a.getString(ARG_TAB) != null) tab = a.getString(ARG_TAB);
        }
        if (saved != null) {
            tab = saved.getString(ARG_TAB, tab);
            token = saved.getString("token", "");
            courseId = saved.getString(ARG_COURSE, courseId);
        }
    }

    @Override
    public void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putString(ARG_TAB, tab);
        out.putString("token", token);
        out.putString(ARG_COURSE, courseId);
    }

    @Override
    protected String[] menuItems() {
        return new String[] {"Open QR image", "Copy device ID"};
    }

    @Override
    protected boolean onMenuItem(String item) {
        if ("Open QR image".equals(item)) pickImage();
        else if ("Copy device ID".equals(item)) copyDeviceId();
        else return false;
        return true;
    }

    @Override
    protected void build(LinearLayout root) {
        root.addView(header("License (QR)", R.drawable.ic_qr_code, action(R.drawable.ic_scan, "Scan with camera", v -> scan())));
        LinearLayout b = scrollBody(root);
        banner(b, bannerIcon(R.drawable.ic_shield_check), T.t("Course License Verification"), T.t("Scan the license QR code to authorize course packages (.pau)"), R.drawable.ic_book_open);
        // "purchase" (re-bind request from the status list) is part of My License.
        String shown = "purchase".equals(tab) ? "device" : tab;
        String[][] items = {{"activate", T.t("Verify License")}, {"device", T.t("My License")}, {"status", T.t("Licensed Courses")}};
        b.addView(tabs(items, new int[] {R.drawable.ic_qr_code, R.drawable.ic_smartphone, R.drawable.ic_layers}, shown, id -> setTab(id)));
        switch (shown) {
            case "device":
                device(b);
                purchase(b);
                break;
            case "status":
                status(b);
                break;
            default:
                activate(b);
        }
    }

    private void scan() {
        startActivityForResult(new Intent(ctx(), ScanActivity.class), REQ_SCAN);
    }

    private void copyDeviceId() {
        ClipboardManager cm = (ClipboardManager) ctx().getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("Device ID", store.deviceId));
        Ui.toast(ctx(), T.t("Device ID copied."));
    }

    /* ---------------- status ---------------- */

    private void status(final LinearLayout b) {
        async(() -> store.licenses.list(), list -> {
            int active = 0;
            for (Licenses.Info i : list) if (LicenseToken.ACTIVE.equals(i.state)) active++;
            int columns = columns(R.integer.stat_columns);
            LinearLayout[] grid = grid(b, 2, Math.min(2, columns));
            cell(grid, 0, Math.min(2, columns), stat(R.drawable.ic_shield_check, R.color.green, R.color.tintGreen, "Licensed Courses", String.valueOf(active)));
            cell(grid, 1, Math.min(2, columns), stat(R.drawable.ic_smartphone, R.color.blue, R.color.tintBlue, "Licenses", String.valueOf(list.size())));
            if (list.isEmpty()) {
                empty(b, R.drawable.ic_key_round, "No license activated yet", "Import the course package (.pau) first; then activate its license here.");
                button(b, "Activate License", R.drawable.ic_key_round, true, v -> setTab("activate"));
                return;
            }
            for (final Licenses.Info i : list) {
                LinearLayout c = card(b, null, 0);
                LinearLayout top = new LinearLayout(ctx());
                top.setGravity(Gravity.CENTER_VERTICAL);
                top.addView(Ui.courseBadge(ctx(), i.courseTitle, 44));
                TextView t = Ui.text(ctx(), i.courseTitle, 16, col(R.color.textPrimary), true);
                t.setPadding(dp(12), 0, dp(8), 0);
                top.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
                top.addView(licenseBadge(i.state));
                c.addView(top);
                if (!LicenseToken.ACTIVE.equals(i.state)) {
                    TextView reason = Ui.text(ctx(), T.t(i.reason), 14, col(R.color.red), false);
                    reason.setPadding(0, dp(8), 0, 0);
                    c.addView(reason);
                }
                kv(c, "License Number", i.maskedNumber == null ? T.t("Not needed (QR code only)") : i.maskedNumber);
                kv(c, "License Type", T.t(i.machineBound ? "Machine-bound" : "Floating"));
                kv(c, "Bound Device", i.bindId == null ? "-" : i.bindId + (i.boundToThisDevice ? "  (" + T.t("This Device") + ")" : ""));
                kv(c, "Activation Date", Ui.date(i.activatedAt));
                kv(c, "Expiration", i.expiresAt == null ? T.t("Permanent") : Ui.date(i.expiresAt));
                kv(c, "Last verified", Ui.dateTime(i.lastVerifiedAt));
                if (i.serverStatus != null)
                    kv(c, "Administrator status", T.t(statusLabel(i.serverStatus)) + " · " + Ui.dateTime(i.serverStatusAt) + (i.serverReason == null || i.serverReason.isEmpty() ? "" : "\n" + i.serverReason));
                LinearLayout actions = new LinearLayout(ctx());
                actions.addView(button(null, "Verify", R.drawable.ic_shield_check, false, v -> async(() -> store.licenses.verify(i.courseId), r -> {
                    Ui.info(ctx(), "Verify", LicenseToken.ACTIVE.equals(r.state) ? T.t("License verified: authorized for this device.") : T.t(r.reason));
                    rebuild();
                })), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
                lp.leftMargin = dp(8);
                actions.addView(button(null, "QR", R.drawable.ic_qr_code, false, v -> showQr(i.courseTitle, i.token, i.maskedNumber == null ? T.t("This QR code activates the course on the device it is issued for.") : T.t("The QR code alone cannot unlock the course; the license number is also required."))), lp);
                LinearLayout.LayoutParams lp2 = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
                lp2.leftMargin = dp(8);
                actions.addView(button(null, "Deactivate", R.drawable.ic_trash_2, false, v -> Ui.confirm(ctx(), "Deactivate license",
                    T.t(i.maskedNumber == null ? "Remove the license of \"{title}\" from this device? You need the QR code to activate it again." : "Remove the license of \"{title}\" from this device? You need the QR code and license number to activate it again.", "title", i.courseTitle), "Deactivate", true,
                    () -> async(() -> {
                        store.licenses.remove(i.id);
                        return true;
                    }, ok -> rebuild()))), lp2);
                c.addView(actions, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 8, 0, 0));
                if (!LicenseToken.ACTIVE.equals(i.state) && i.bindId != null && !i.boundToThisDevice)
                    button(c, "Rebind to This Device", R.drawable.ic_smartphone, false, v -> {
                        courseId = i.courseId;
                        setTab("purchase");
                    });
            }
        });
    }

    /** Status names of the QR License Generator (.slspstatus). */
    static String statusLabel(String status) {
        switch (status) {
            case "revoked":
                return "Revoked";
            case "deactivated":
                return "Deactivated";
            case "activated":
                return "Active";
            case "issued":
                return "Issued";
            default:
                return status;
        }
    }

    private void setTab(String t) {
        tab = t;
        rebuildFromTop();
    }

    /* ---------------- activation ---------------- */

    private void activate(LinearLayout b) {
        LinearLayout c = card(b, null, 0);
        c.setGravity(Gravity.CENTER_HORIZONTAL);
        // QR frame picture: tap to scan.
        FrameLayout frame = new FrameLayout(ctx());
        frame.setBackgroundResource(R.drawable.qr_frame);
        ImageView qrIcon = new ImageView(ctx());
        qrIcon.setImageResource(R.drawable.ic_qr_code);
        Ui.tint(qrIcon, col(R.color.textPrimary));
        frame.addView(qrIcon, new FrameLayout.LayoutParams(dp(78), dp(78), Gravity.CENTER));
        frame.setOnClickListener(v -> scan());
        c.addView(frame, new LinearLayout.LayoutParams(dp(132), dp(132)));
        View scanButton = button(null, "Scan QR License", R.drawable.ic_camera, true, v -> scan());
        View imageButton = softButton(null, "Open QR image", R.drawable.ic_image, v -> pickImage());
        if (narrow()) {
            c.addView(scanButton, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, dp(52), 0, 12, 0, 4));
            c.addView(imageButton, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, dp(50), 0, 4, 0, 4));
        } else {
            LinearLayout row = new LinearLayout(ctx());
            row.addView(scanButton, new LinearLayout.LayoutParams(0, dp(52), 1));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, dp(52), 1);
            lp.leftMargin = dp(8);
            row.addView(imageButton, lp);
            c.addView(row, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 12, 0, 4));
        }
        // "or" separator.
        LinearLayout or = new LinearLayout(ctx());
        or.setGravity(Gravity.CENTER_VERTICAL);
        View l1 = new View(ctx());
        l1.setBackgroundColor(col(R.color.divider));
        or.addView(l1, new LinearLayout.LayoutParams(0, 1, 1));
        or.addView(Ui.text(ctx(), "  " + T.t("or") + "  ", 15, col(R.color.textSecondary), false));
        View l2 = new View(ctx());
        l2.setBackgroundColor(col(R.color.divider));
        or.addView(l2, new LinearLayout.LayoutParams(0, 1, 1));
        c.addView(or, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 8, 0, 8));
        TextView pasteLabel = Ui.text(ctx(), T.t("Paste the license QR code"), 17, col(R.color.textPrimary), true);
        c.addView(pasteLabel, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        final EditText code = new EditText(ctx());
        code.setHint(T.t("...or paste the license code (SLSP1....)"));
        code.setText(token);
        code.setMinLines(2);
        code.setMaxLines(4);
        code.setTextSize(13);
        code.setBackgroundResource(R.drawable.bg_input);
        code.setPadding(dp(14), dp(10), dp(14), dp(10));
        code.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        // A pasted code is kept when the screen rotates or the page is rebuilt (the license number is not kept: it is a secret).
        code.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {
            }

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {
            }

            @Override
            public void afterTextChanged(Editable s) {
                String t = s.toString().trim();
                if (t.equals(token)) return;
                token = t;
                // Checks a pasted code shortly after typing stops (shows the course and whether a number is needed).
                if (describeLater != null) Ui.removeCallbacks(describeLater);
                describeLater = () -> {
                    if (isAdded() && inspectView != null) describe(token, inspectView, numberBox);
                };
                Ui.postDelayed(describeLater, 400);
            }
        });
        c.addView(code, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 6, 0, 0));
        final TextView inspect = Ui.text(ctx(), "", 14, col(R.color.textPrimary), false);
        inspect.setPadding(0, dp(6), 0, dp(6));
        c.addView(inspect, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        inspectView = inspect;
        // The license number only for older (version 1) licenses; QR-only (version 2) licenses need nothing else.
        final LinearLayout numBox = new LinearLayout(ctx());
        numBox.setOrientation(LinearLayout.VERTICAL);
        numBox.setVisibility(View.GONE);
        numberBox = numBox;
        c.addView(numBox, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        numBox.addView(Ui.text(ctx(), T.t("Older license: enter the license number you received"), 14, col(R.color.textPrimary), true));
        final EditText num = new EditText(ctx());
        num.setHint(T.t("License Number"));
        num.setText(number);
        num.setSingleLine(true);
        num.setBackgroundResource(R.drawable.bg_input);
        num.setPadding(dp(14), dp(10), dp(14), dp(10));
        num.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        num.setImeOptions(EditorInfo.IME_ACTION_DONE);
        numBox.addView(num, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 6, 0, 0));
        if (!token.isEmpty()) describe(token, inspect, numBox);
        final View activateButton = button(c, "Verify", R.drawable.ic_check_circle_2, true, v -> {
            token = code.getText().toString().trim();
            number = numBox.getVisibility() == View.VISIBLE ? num.getText().toString() : "";
            if (token.isEmpty()) {
                // Nothing pasted: verify the licenses already on this device.
                asyncBusy(v, () -> {
                    List<Licenses.Info> list = store.licenses.list();
                    for (Licenses.Info i : list) store.licenses.verify(i.courseId);
                    return list.size();
                }, n -> {
                    Ui.toast(ctx(), n == 0 ? T.t("No license activated yet") : T.t("Licenses verified: {n}", "n", n));
                    rebuild();
                });
                return;
            }
            // Activation decrypts the course to prove the key; the button stays disabled meanwhile.
            asyncBusy(v, () -> store.licenses.activate(token, number), info -> {
                token = "";
                number = "";
                courseId = info.courseId;
                Ui.info(ctx(), "Activate License", T.t("License activated. The course is now available.") + "\n\n" + info.courseTitle);
                rebuildFromTop();
            });
        });
        ((LinearLayout.LayoutParams) activateButton.getLayoutParams()).height = dp(54);
        num.setOnEditorActionListener((v, action, event) -> {
            if (action != EditorInfo.IME_ACTION_DONE) return false;
            if (activateButton.isEnabled()) activateButton.performClick();
            return true;
        });
        final LinearLayout result = new LinearLayout(ctx());
        result.setOrientation(LinearLayout.VERTICAL);
        b.addView(result);
        async(() -> store.licenses.list(), list -> licenseResult(result, list));
    }

    /** The "License Valid" card of the license chosen on this page (or the latest activated one). */
    private void licenseResult(LinearLayout parent, List<Licenses.Info> list) {
        if (list.isEmpty()) return;
        Licenses.Info pick = list.get(0);
        for (Licenses.Info i : list) if (i.courseId.equals(courseId) && LicenseToken.ACTIVE.equals(i.state)) pick = i;
        final Licenses.Info i = pick;
        boolean ok = LicenseToken.ACTIVE.equals(i.state);
        LinearLayout c = new LinearLayout(ctx());
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackground(Ui.rounded(col(ok ? R.color.tintGreen : R.color.tintRed), dp(18)));
        c.setPadding(dp(14), dp(14), dp(14), dp(12));
        parent.addView(c, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 14));
        LinearLayout head = new LinearLayout(ctx());
        head.setGravity(Gravity.CENTER_VERTICAL);
        ImageView shield = new ImageView(ctx());
        shield.setImageResource(ok ? R.drawable.ic_shield_check : R.drawable.ic_alert_triangle);
        Ui.tint(shield, col(ok ? R.color.green : R.color.red));
        head.addView(shield, new LinearLayout.LayoutParams(dp(44), dp(44)));
        LinearLayout ht = new LinearLayout(ctx());
        ht.setOrientation(LinearLayout.VERTICAL);
        ht.setPadding(dp(12), 0, 0, 0);
        ht.addView(Ui.text(ctx(), T.t(ok ? "License Valid" : "License not valid"), 21, col(ok ? R.color.green : R.color.red), true));
        ht.addView(Ui.text(ctx(), ok ? T.t("This license is authorized for your device.") : T.t(i.reason), 14, col(ok ? R.color.green : R.color.red), false));
        head.addView(ht, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        c.addView(head);
        LinearLayout rows = new LinearLayout(ctx());
        rows.setOrientation(LinearLayout.VERTICAL);
        rows.setBackground(Ui.rounded(col(R.color.surface), dp(14)));
        rows.setPadding(dp(12), dp(4), dp(12), dp(4));
        c.addView(rows, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 12, 0, 10));
        detailRow(rows, R.drawable.ic_key_round, "License Number", Ui.text(ctx(), i.maskedNumber == null ? T.t("Not needed (QR code only)") : i.maskedNumber, 14, col(R.color.textPrimary), false));
        detailRow(rows, R.drawable.ic_book_open, "Course", Ui.text(ctx(), i.courseTitle, 14, col(R.color.textPrimary), false));
        Library.Pkg pkg = store.library.find(i.courseId);
        detailRow(rows, R.drawable.ic_layers, "Package File", Ui.text(ctx(), pkg == null ? "-" : pkg.title + " v" + pkg.versionLabel + ".pau", 14, col(R.color.textPrimary), false));
        detailRow(rows, R.drawable.ic_calendar, "Validity", Ui.text(ctx(), Ui.date(i.activatedAt) + " – " + (i.expiresAt == null ? T.t("Permanent") : Ui.date(i.expiresAt)), 14, col(R.color.textPrimary), false));
        LinearLayout bound = new LinearLayout(ctx());
        bound.setGravity(Gravity.CENTER_VERTICAL);
        bound.addView(Ui.text(ctx(), i.machineBound ? (i.boundToThisDevice ? T.t("This Android Device") : i.bindId) : T.t("Floating"), 14, col(R.color.textPrimary), false));
        if (ok) bound.addView(chip(T.t("Authorized"), 0, R.color.green, R.color.tintGreen), Ui.lpMargins(ctx(), ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, 8, 0, 0, 0));
        detailRow(rows, R.drawable.ic_smartphone, "Bound Device", bound);
        View view = softButton(null, "View Course", R.drawable.ic_book_open, v -> {
            Bundle a = new Bundle();
            a.putString(LearningPage.ARG_COURSE, i.courseId);
            main().show(LicenseToken.ACTIVE.equals(i.state) ? "learning" : "courses", LicenseToken.ACTIVE.equals(i.state) ? a : null);
        });
        View unbind = softButton(null, "Unbind Device", R.drawable.ic_unlink, v -> Ui.confirm(ctx(), "Deactivate license",
            T.t(i.maskedNumber == null ? "Remove the license of \"{title}\" from this device? You need the QR code to activate it again." : "Remove the license of \"{title}\" from this device? You need the QR code and license number to activate it again.", "title", i.courseTitle),
            "Deactivate", true, () -> async(() -> {
                store.licenses.remove(i.id);
                return true;
            }, x -> rebuild())));
        View details = softButton(null, "Details", R.drawable.ic_info, v -> licenseDetails(i));
        if (narrow()) {
            buttonRow(c, view, details);
            buttonRow(c, unbind);
        } else buttonRow(c, view, unbind, details);
    }

    private void detailRow(LinearLayout rows, int icon, String label, View value) {
        if (rows.getChildCount() > 0) divider(rows);
        LinearLayout r = new LinearLayout(ctx());
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(0, dp(9), 0, dp(9));
        ImageView ic = new ImageView(ctx());
        ic.setImageResource(icon);
        Ui.tint(ic, col(R.color.textSecondary));
        r.addView(ic, Ui.lpMargins(ctx(), dp(20), dp(20), 0, 0, 12, 0));
        r.addView(Ui.text(ctx(), T.t(label), 14, col(R.color.textSecondary), false), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.8f));
        LinearLayout v = new LinearLayout(ctx());
        v.setGravity(Gravity.CENTER_VERTICAL);
        v.addView(value);
        r.addView(v, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.2f));
        rows.addView(r);
    }

    private void licenseDetails(Licenses.Info i) {
        LinearLayout box = new LinearLayout(ctx());
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(22), dp(8), dp(22), 0);
        kv(box, "Course", i.courseTitle);
        kv(box, "Status", T.t(i.reason));
        kv(box, "License Number", i.maskedNumber == null ? T.t("Not needed (QR code only)") : i.maskedNumber);
        kv(box, "License Type", T.t(i.machineBound ? "Machine-bound" : "Floating"));
        kv(box, "Bound Device", i.bindId == null ? "-" : i.bindId);
        kv(box, "Issued", Ui.date(i.issuedAt));
        kv(box, "Activation Date", Ui.date(i.activatedAt));
        kv(box, "Expiration", i.expiresAt == null ? T.t("Permanent") : Ui.date(i.expiresAt));
        kv(box, "Last verified", Ui.dateTime(i.lastVerifiedAt));
        if (i.serverStatus != null) kv(box, "Administrator status", T.t(statusLabel(i.serverStatus)) + " · " + Ui.dateTime(i.serverStatusAt));
        android.widget.ScrollView sv = new android.widget.ScrollView(ctx());
        sv.addView(box);
        new androidx.appcompat.app.AlertDialog.Builder(ctx()).setTitle(T.t("License Details")).setView(sv).setNegativeButton(T.t("Close"), null)
            .setPositiveButton(T.t("QR"), (x, y) -> showQr(i.courseTitle, i.token, i.maskedNumber == null ? T.t("This QR code activates the course on the device it is issued for.")
                : T.t("The QR code alone cannot unlock the course; the license number is also required."))).show();
    }

    private void describe(String text, final TextView out, final LinearLayout numBox) {
        if (text == null || text.isEmpty()) {
            out.setText("");
            numBox.setVisibility(View.GONE);
            return;
        }
        async(() -> {
            try {
                return store.licenses.inspect(text);
            } catch (UserException e) {
                Licenses.Info i = new Licenses.Info();
                i.reason = e.getMessage();
                i.state = LicenseToken.INVALID;
                return i;
            }
        }, i -> {
            if (!text.equals(token)) return; // the code changed meanwhile
            if (i.courseId == null) {
                out.setText(T.t(i.reason));
                out.setTextColor(col(R.color.red));
                numBox.setVisibility(View.GONE);
                return;
            }
            numBox.setVisibility(i.needsNumber ? View.VISIBLE : View.GONE);
            String s = T.t("Course") + ": " + (i.courseTitle == null ? T.t("Course not installed") : i.courseTitle) + "\n"
                + T.t("License Type") + ": " + T.t(i.machineBound ? "Machine-bound" : "Floating") + (i.bindId != null ? " (" + i.bindId + ")" : "") + "\n"
                + T.t("Expires") + ": " + (i.expiresAt == null ? T.t("Permanent") : Ui.date(i.expiresAt));
            if (i.reason != null) s += "\n⚠ " + T.t(i.reason);
            out.setText(s);
            out.setTextColor(col(i.reason == null ? R.color.green : R.color.red));
        });
    }

    private void pickImage() {
        Intent i = new Intent(Build.VERSION.SDK_INT >= 19 ? Intent.ACTION_OPEN_DOCUMENT : Intent.ACTION_GET_CONTENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("image/*");
        startActivityForResult(Intent.createChooser(i, T.t("Open QR image")), REQ_IMAGE);
    }

    @Override
    public void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (resultCode != Activity.RESULT_OK || data == null) {
            pendingRequestFile = null;
            return;
        }
        if (requestCode == REQ_SCAN) {
            token = data.getStringExtra(ScanActivity.EXTRA_TEXT);
            tab = "activate";
            rebuild();
        } else if (requestCode == REQ_IMAGE && data.getData() != null) {
            final Uri uri = data.getData();
            async(() -> {
                Bitmap bmp;
                try (InputStream in = ctx().getContentResolver().openInputStream(uri)) {
                    bmp = BitmapFactory.decodeStream(in);
                }
                if (bmp == null) throw new UserException("The image could not be opened.");
                String text = Qr.fromBitmap(bmp);
                if (text == null) throw new UserException("No QR code was found in the image.");
                return text;
            }, text -> {
                token = text;
                tab = "activate";
                rebuild();
            });
        } else if (requestCode == REQ_SAVE_REQUEST && data.getData() != null && pendingRequestFile != null) {
            final String content = pendingRequestFile;
            pendingRequestFile = null;
            final Uri uri = data.getData();
            async(() -> {
                try (OutputStream out = ctx().getContentResolver().openOutputStream(uri)) {
                    if (out == null) throw new UserException("The file could not be saved.");
                    out.write(Bytes.utf8(content));
                }
                return true;
            }, ok -> Ui.toast(ctx(), T.t("Saved.")));
        }
    }

    /* ---------------- purchase request ---------------- */

    private void purchase(final LinearLayout b) {
        LinearLayout c = card(b, "Request a license (purchase)", R.drawable.ic_qr_code);
        c.addView(Ui.text(ctx(), T.t("Show this QR code to your teacher or the license administrator, or send them the request file. It contains only the course and this device ID – no password or key."), 14, col(R.color.textSecondary), false));
        final List<Library.Pkg> pkgs = store.library.packages();
        if (pkgs.isEmpty()) {
            empty(c, R.drawable.ic_book_open, "Course not installed", "Import the course package (.pau) first; then activate its license here.");
            return;
        }
        if (courseId == null) courseId = pkgs.get(0).courseId;
        Spinner sp = new Spinner(ctx());
        List<String> names = new ArrayList<>();
        int sel = 0;
        for (int i = 0; i < pkgs.size(); i++) {
            names.add(pkgs.get(i).title + "  (v" + pkgs.get(i).versionLabel + ")");
            if (pkgs.get(i).courseId.equals(courseId)) sel = i;
        }
        sp.setAdapter(new ArrayAdapter<>(ctx(), android.R.layout.simple_spinner_dropdown_item, names));
        sp.setSelection(sel, false);
        sp.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            @Override
            public void onItemSelected(AdapterView<?> p, android.view.View v, int pos, long id) {
                if (!pkgs.get(pos).courseId.equals(courseId)) {
                    courseId = pkgs.get(pos).courseId;
                    rebuild();
                }
            }

            @Override
            public void onNothingSelected(AdapterView<?> p) {
            }
        });
        c.addView(sp, Ui.lpMargins(ctx(), ViewGroup.LayoutParams.MATCH_PARENT, dp(50), 0, 10, 0, 6));
        final ImageView qr = new ImageView(ctx());
        c.addView(qr, Ui.lpMargins(ctx(), dp(260), dp(260), 0, 8, 0, 8));
        ((LinearLayout.LayoutParams) qr.getLayoutParams()).gravity = Gravity.CENTER_HORIZONTAL;
        final TextView codeView = Ui.text(ctx(), "", 11, col(R.color.textSecondary), false);
        codeView.setTextIsSelectable(true);
        c.addView(codeView);
        final String cid = courseId;
        async(() -> store.licenses.purchaseRequest(cid, null), text -> {
            qr.setImageBitmap(Qr.encode(text, dp(260), true));
            codeView.setText(text);
        });
        kv(c, "Device ID", store.deviceId);
        LinearLayout row = new LinearLayout(ctx());
        row.addView(button(null, "Share", R.drawable.ic_share_2, true, v -> async(() -> store.licenses.purchaseRequestFile(cid, null), text -> {
            Intent i = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text).putExtra(Intent.EXTRA_SUBJECT, "License request " + store.deviceId);
            startActivity(Intent.createChooser(i, T.t("Share")));
        })), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        if (Build.VERSION.SDK_INT >= 19) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
            lp.leftMargin = dp(8);
            row.addView(button(null, "Save request file", R.drawable.ic_file_down, false, v -> async(() -> store.licenses.purchaseRequestFile(cid, null), text -> {
                pendingRequestFile = text;
                startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("text/plain")
                    .putExtra(Intent.EXTRA_TITLE, "license-request-" + store.deviceId + ".txt"), REQ_SAVE_REQUEST);
            })), lp);
        }
        c.addView(row);
        c.addView(Ui.text(ctx(), T.t("You receive a license QR code.") + " " + T.t("When you receive the new license for this device, activate it on the Activate License tab."), 13, col(R.color.textSecondary), false));
    }

    /* ---------------- device ---------------- */

    private void device(LinearLayout b) {
        LinearLayout c = card(b, "This Device", R.drawable.ic_smartphone);
        TextView id = Ui.text(ctx(), store.deviceId, 24, col(R.color.primary), true);
        id.setTypeface(android.graphics.Typeface.MONOSPACE);
        id.setTextIsSelectable(true);
        c.addView(id);
        c.addView(Ui.text(ctx(), T.t("Machine-bound licenses are issued for this ID. It is derived from the Windows installation and reveals no hardware serial numbers.").replace("the Windows installation", "this Android installation"), 14, col(R.color.textSecondary), false));
        softButton(c, "Copy device ID", R.drawable.ic_copy, v -> copyDeviceId());
        LinearLayout about = card(b, "About Licensing", R.drawable.ic_info);
        about.addView(Ui.text(ctx(), T.t("Each course package is encrypted. To open a course on this computer you need a license for it, issued by your teacher or the course provider.").replace("computer", "device")
            + "\n\n" + T.t("Licenses are checked again every time a course is opened. Licenses for another device, another course version, expired licenses or modified licenses are rejected.")
            + "\n\n" + T.t("Scanning the license QR code activates the course. Older licenses also need the license number delivered with them."), 14, col(R.color.textPrimary), false));
    }

    private void showQr(String title, String text, String note) {
        LinearLayout box = new LinearLayout(ctx());
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setPadding(dp(16), dp(10), dp(16), 0);
        ImageView iv = new ImageView(ctx());
        iv.setImageBitmap(Qr.encode(text, dp(280), false));
        box.addView(iv, new LinearLayout.LayoutParams(dp(280), dp(280)));
        box.addView(Ui.text(ctx(), note, 13, col(R.color.textSecondary), false));
        new AlertDialog.Builder(ctx()).setTitle(title).setView(box).setPositiveButton(T.t("OK"), null).show();
    }
}
