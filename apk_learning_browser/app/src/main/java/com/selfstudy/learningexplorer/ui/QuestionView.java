package com.selfstudy.learningexplorer.ui;

import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.text.Editable;
import android.text.Html;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.CheckBox;
import android.widget.CompoundButton;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.GridLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.Spinner;
import android.widget.TextView;

import com.google.android.material.button.MaterialButton;
import com.selfstudy.learningexplorer.R;
import com.selfstudy.learningexplorer.core.DocHtml;
import com.selfstudy.learningexplorer.core.Shuffle;
import com.selfstudy.learningexplorer.data.Store;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Answers one question of any of the seven types (single choice, multiple
 * choice, fill in the blank, matching, figure selection, audio listening,
 * jigsaw). Produces responses in the scorer form used by
 * {@link com.selfstudy.learningexplorer.core.Scoring}; in review mode it
 * shows the correct answers. Display orders follow the shared seeded shuffles
 * so every device shows the same order.
 */
public final class QuestionView extends LinearLayout {
    private static final Pattern BLANK = Pattern.compile("\\[\\[([A-Za-z0-9_-]{1,32})\\]\\]");

    private final Activity activity;
    private final JSONObject q;
    private final JSONObject spec;
    private final String courseId;
    private final Store store;
    private Runnable onChange;
    private boolean locked;

    // state
    private String singleId;
    private final Set<String> multi = new HashSet<>();
    private final Map<String, String> blanks = new HashMap<>();
    private final Map<String, String> matches = new HashMap<>();
    private final Set<String> regions = new HashSet<>();
    private String audioText = "";
    private int[] placement;
    private boolean moved;
    private int selectedPiece = -1;

    // views
    private final List<CompoundButton> choiceButtons = new ArrayList<>();
    private final List<String> choiceIds = new ArrayList<>();
    private final Map<String, EditText> blankInputs = new HashMap<>();
    private final Map<String, Spinner> matchSpinners = new HashMap<>();
    private List<Shuffle.Item> matchItems = new ArrayList<>();
    private FigureView figure;
    private GridLayout jigsawGrid;
    private Bitmap jigsawImage;
    private EditText audioInput;
    private final LinearLayout answerBox;

    public QuestionView(Activity activity, JSONObject question, String courseId) {
        super(activity);
        this.activity = activity;
        this.q = question;
        this.spec = question.optJSONObject("spec") == null ? new JSONObject() : question.optJSONObject("spec");
        this.courseId = courseId;
        this.store = Store.get(activity);
        setOrientation(VERTICAL);
        TextView title = Ui.text(activity, q.optString("title"), 18, Ui.color(activity, R.color.textPrimary), true);
        addView(title);
        JSONObject content = q.optJSONObject("content");
        String plain = DocHtml.plainText(content).trim();
        if (DocHtml.hasContent(content) && !plain.equals(q.optString("title").trim())) {
            TextView body = Ui.text(activity, "", 15, Ui.color(activity, R.color.textPrimary), false);
            body.setText(Html.fromHtml(DocHtml.render(content).replaceAll("<figure[^>]*>.*?</figure>", "")));
            body.setPadding(0, Ui.dp(activity, 6), 0, 0);
            addView(body);
        }
        if (!q.optString("description").isEmpty()) {
            TextView d = Ui.text(activity, q.optString("description"), 14, Ui.color(activity, R.color.textSecondary), false);
            d.setPadding(0, Ui.dp(activity, 4), 0, 0);
            addView(d);
        }
        answerBox = new LinearLayout(activity);
        answerBox.setOrientation(VERTICAL);
        addView(answerBox, Ui.lpMargins(activity, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 12, 0, 0));
        build();
    }

    public void setOnChange(Runnable r) {
        onChange = r;
    }

    private void changed() {
        if (onChange != null) onChange.run();
    }

    private int dp(float v) {
        return Ui.dp(activity, v);
    }

    private TextView hint(String text) {
        TextView t = Ui.text(activity, T.t(text), 13, Ui.color(activity, R.color.textSecondary), false);
        t.setPadding(0, 0, 0, dp(8));
        answerBox.addView(t);
        return t;
    }

    /* ---------------- building ---------------- */

    private void build() {
        switch (spec.optString("type")) {
            case "single_choice":
                hint("Select one answer.");
                choices(options(spec.optJSONArray("options")), false);
                break;
            case "multiple_choice":
                hint("Select all correct answers.");
                choices(options(spec.optJSONArray("options")), true);
                break;
            case "fill_blank":
                fillBlank();
                break;
            case "matching":
                matching();
                break;
            case "figure_selection":
                hint("Click the region(s) of the figure that answer the question.");
                figure();
                break;
            case "audio_listening":
                audio();
                break;
            case "jigsaw":
                hint("Click two pieces to swap them until the picture is complete.");
                jigsaw();
                break;
            default:
                hint("This question type is not supported by this version.");
        }
    }

    private List<JSONObject> options(JSONArray a) {
        List<JSONObject> list = new ArrayList<>();
        for (int i = 0; a != null && i < a.length(); i++) list.add(a.optJSONObject(i));
        return spec.optBoolean("shuffle") ? Shuffle.seeded(list, q.optString("id")) : list;
    }

    private void choices(List<JSONObject> opts, final boolean multiple) {
        RadioGroup group = multiple ? null : new RadioGroup(activity);
        for (int i = 0; i < opts.size(); i++) {
            final JSONObject o = opts.get(i);
            final String id = o.optString("id");
            String label = (char) ('A' + i) + ".  " + o.optString("text");
            CompoundButton b = multiple ? new CheckBox(activity) : new RadioButton(activity);
            b.setText(label);
            b.setTextSize(16);
            b.setPadding(dp(8), dp(10), dp(8), dp(10));
            b.setBackground(Ui.rounded(Ui.color(activity, R.color.surfaceAlt), dp(12)));
            b.setOnCheckedChangeListener((btn, checked) -> {
                if (locked) return;
                if (multiple) {
                    if (checked) multi.add(id);
                    else multi.remove(id);
                } else if (checked) singleId = id;
                changed();
            });
            choiceButtons.add(b);
            choiceIds.add(id);
            LinearLayout.LayoutParams lp = Ui.lpMargins(activity, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 8);
            if (group != null) group.addView(b, new RadioGroup.LayoutParams(lp));
            else answerBox.addView(b, lp);
            String img = o.isNull("imageAssetId") ? null : o.optString("imageAssetId", null);
            if (img != null && !img.isEmpty()) {
                ImageView iv = new ImageView(activity);
                iv.setAdjustViewBounds(true);
                loadImage(iv, img);
                LinearLayout.LayoutParams il = Ui.lpMargins(activity, ViewGroup.LayoutParams.MATCH_PARENT, dp(140), 32, 0, 0, 10);
                if (group != null) group.addView(iv, new RadioGroup.LayoutParams(il));
                else answerBox.addView(iv, il);
            }
        }
        if (group != null) answerBox.addView(group);
    }

    private void fillBlank() {
        String template = spec.optString("template");
        hint("Type your answer");
        FlowText flow = new FlowText(activity);
        Matcher m = BLANK.matcher(template);
        int last = 0;
        int n = 0;
        while (m.find()) {
            flow.addText(template.substring(last, m.start()));
            final String id = m.group(1);
            EditText e = new EditText(activity);
            e.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
            e.setMinWidth(dp(110));
            e.setHint("(" + (++n) + ")");
            e.setSingleLine(true);
            e.addTextChangedListener(new TextWatcher() {
                @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
                @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
                @Override
                public void afterTextChanged(Editable s) {
                    if (locked) return;
                    blanks.put(id, s.toString());
                    changed();
                }
            });
            blankInputs.put(id, e);
            flow.addView(e);
            last = m.end();
        }
        flow.addText(template.substring(last));
        answerBox.addView(flow);
    }

    private void matching() {
        hint("Choose a match...");
        matchItems = Shuffle.matchingItems(q);
        List<String> labels = new ArrayList<>();
        labels.add(T.t("Choose a match..."));
        for (Shuffle.Item it : matchItems) labels.add(it.text);
        JSONArray pairs = spec.optJSONArray("pairs");
        for (int i = 0; pairs != null && i < pairs.length(); i++) {
            final String left = pairs.optJSONObject(i).optString("id");
            LinearLayout row = new LinearLayout(activity);
            row.setOrientation(VERTICAL);
            row.setBackground(Ui.rounded(Ui.color(activity, R.color.surfaceAlt), dp(12)));
            row.setPadding(dp(12), dp(10), dp(12), dp(10));
            row.addView(Ui.text(activity, pairs.optJSONObject(i).optString("left"), 16, Ui.color(activity, R.color.textPrimary), true));
            Spinner sp = new Spinner(activity);
            sp.setAdapter(new ArrayAdapter<>(activity, android.R.layout.simple_spinner_dropdown_item, labels));
            sp.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
                @Override
                public void onItemSelected(AdapterView<?> p, View v, int pos, long id) {
                    if (locked) return;
                    if (pos == 0) matches.remove(left);
                    else matches.put(left, matchItems.get(pos - 1).key);
                    changed();
                }

                @Override
                public void onNothingSelected(AdapterView<?> p) {
                }
            });
            matchSpinners.put(left, sp);
            row.addView(sp);
            answerBox.addView(row, Ui.lpMargins(activity, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 0, 0, 8));
        }
    }

    private void figure() {
        String img = spec.isNull("imageAssetId") ? null : spec.optString("imageAssetId", null);
        if (img == null || img.isEmpty()) {
            hint("This question has no figure.");
            return;
        }
        figure = new FigureView(activity);
        figure.regions = spec.optJSONArray("regions");
        answerBox.addView(figure, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        loadBitmap(img, b -> figure.setBitmap(b));
    }

    private void audio() {
        String id = spec.isNull("audioAssetId") ? null : spec.optString("audioAssetId", null);
        if (id == null || id.isEmpty()) hint("This question has no audio.");
        else {
            final int max = spec.optInt("maxPlays", 0);
            final int[] plays = {0};
            final MaterialButton play = new MaterialButton(activity);
            play.setText(T.t("Play") + (max > 0 ? "  (" + T.t("{n} plays left", "n", max) + ")" : ""));
            play.setIconResource(R.drawable.ic_volume_2);
            play.setOnClickListener(v -> {
                if (max > 0 && plays[0] >= max) return;
                plays[0]++;
                play.setText(T.t("Play") + (max > 0 ? "  (" + T.t("{n} plays left", "n", max - plays[0]) + ")" : ""));
                if (max > 0 && plays[0] >= max) play.setEnabled(false);
                Media.play(activity, courseId, id);
            });
            answerBox.addView(play);
        }
        String mode = spec.optString("answerMode");
        if ("text".equals(mode)) {
            audioInput = new EditText(activity);
            audioInput.setHint(T.t("Type your answer"));
            audioInput.addTextChangedListener(new TextWatcher() {
                @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
                @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
                @Override
                public void afterTextChanged(Editable s) {
                    if (locked) return;
                    audioText = s.toString();
                    changed();
                }
            });
            answerBox.addView(audioInput);
        } else choices(options(spec.optJSONArray("options")), !"single_choice".equals(mode));
    }

    private void jigsaw() {
        String img = spec.isNull("imageAssetId") ? null : spec.optString("imageAssetId", null);
        final int rows = Math.max(1, spec.optInt("rows", 2));
        final int cols = Math.max(1, spec.optInt("cols", 2));
        placement = Shuffle.initialJigsaw(q.optString("id"), rows * cols);
        if (img == null || img.isEmpty()) {
            hint("This puzzle has no picture.");
            return;
        }
        jigsawGrid = new GridLayout(activity);
        jigsawGrid.setColumnCount(cols);
        jigsawGrid.setRowCount(rows);
        answerBox.addView(jigsawGrid, new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        loadBitmap(img, b -> {
            jigsawImage = b;
            renderJigsaw();
        });
    }

    private void renderJigsaw() {
        if (jigsawGrid == null || jigsawImage == null) return;
        jigsawGrid.removeAllViews();
        int rows = jigsawGrid.getRowCount();
        int cols = jigsawGrid.getColumnCount();
        int total = activity.getResources().getDisplayMetrics().widthPixels - dp(80);
        int cell = Math.min(dp(120), total / cols);
        int pw = jigsawImage.getWidth() / cols;
        int ph = jigsawImage.getHeight() / rows;
        int cellH = Math.round(cell * (ph / (float) Math.max(1, pw)));
        for (int slot = 0; slot < rows * cols; slot++) {
            int piece = placement[slot];
            Bitmap part = Bitmap.createBitmap(jigsawImage, (piece % cols) * pw, (piece / cols) * ph, pw, ph);
            ImageView iv = new ImageView(activity);
            iv.setImageBitmap(part);
            iv.setScaleType(ImageView.ScaleType.FIT_XY);
            iv.setPadding(dp(1), dp(1), dp(1), dp(1));
            iv.setBackgroundColor(slot == selectedPiece ? Ui.color(activity, R.color.primary) : Color.WHITE);
            final int s = slot;
            iv.setOnClickListener(v -> {
                if (locked) return;
                if (selectedPiece < 0) selectedPiece = s;
                else {
                    int t = placement[s];
                    placement[s] = placement[selectedPiece];
                    placement[selectedPiece] = t;
                    selectedPiece = -1;
                    moved = true;
                    changed();
                }
                renderJigsaw();
            });
            GridLayout.LayoutParams lp = new GridLayout.LayoutParams();
            lp.width = cell;
            lp.height = cellH;
            jigsawGrid.addView(iv, lp);
        }
    }

    /* ---------------- images ---------------- */

    private interface BitmapDone {
        void done(Bitmap b);
    }

    private void loadBitmap(final String assetId, final BitmapDone done) {
        Ui.run(activity, () -> {
            byte[] data = store.library.asset(courseId, assetId);
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(data, 0, data.length, o);
            o.inSampleSize = 1;
            while (Math.max(o.outWidth, o.outHeight) / o.inSampleSize > 1600) o.inSampleSize *= 2;
            o.inJustDecodeBounds = false;
            return BitmapFactory.decodeByteArray(data, 0, data.length, o);
        }, b -> {
            if (b != null) done.done(b);
        });
    }

    private void loadImage(final ImageView iv, String assetId) {
        loadBitmap(assetId, iv::setImageBitmap);
    }

    /* ---------------- responses ---------------- */

    /** The current answer in scorer form, or null when nothing was answered. */
    public JSONObject response() {
        try {
            String type = spec.optString("type");
            JSONObject r = new JSONObject().put("type", type);
            switch (type) {
                case "single_choice":
                    return singleId == null ? null : r.put("optionId", singleId);
                case "multiple_choice":
                    return multi.isEmpty() ? null : r.put("optionIds", new JSONArray(new ArrayList<>(multi)));
                case "fill_blank": {
                    JSONObject a = new JSONObject();
                    boolean any = false;
                    for (Map.Entry<String, String> e : blanks.entrySet()) {
                        a.put(e.getKey(), e.getValue());
                        any |= !e.getValue().trim().isEmpty();
                    }
                    return any ? r.put("answers", a) : null;
                }
                case "matching": {
                    if (matches.isEmpty()) return null;
                    JSONObject m = new JSONObject();
                    for (Map.Entry<String, String> e : matches.entrySet()) m.put(e.getKey(), e.getValue());
                    return r.put("matches", m);
                }
                case "figure_selection":
                    return regions.isEmpty() ? null : r.put("regionIds", new JSONArray(new ArrayList<>(regions)));
                case "audio_listening":
                    if (multi.isEmpty() && singleId == null && audioText.trim().isEmpty()) return null;
                    JSONArray ids = new JSONArray(new ArrayList<>(multi));
                    if (singleId != null) ids = new JSONArray().put(singleId);
                    return r.put("optionIds", ids).put("text", audioText);
                case "jigsaw": {
                    if (!moved || placement == null) return null;
                    JSONArray p = new JSONArray();
                    for (int v : placement) p.put(v);
                    return r.put("placement", p).put("moved", true);
                }
                default:
                    return null;
            }
        } catch (Exception e) {
            return null;
        }
    }

    /** Restores a saved answer (scorer form). */
    public void setResponse(JSONObject r) {
        if (r == null) return;
        boolean wasLocked = locked;
        locked = true;
        JSONArray ids = r.optJSONArray("optionIds");
        String one = r.isNull("optionId") ? null : r.optString("optionId", null);
        for (int i = 0; i < choiceButtons.size(); i++) {
            String id = choiceIds.get(i);
            boolean on = id.equals(one) || contains(ids, id);
            choiceButtons.get(i).setChecked(on);
            if (on) {
                if (choiceButtons.get(i) instanceof RadioButton) singleId = id;
                else multi.add(id);
            }
        }
        if ("audio_listening".equals(spec.optString("type")) && "single_choice".equals(spec.optString("answerMode")) && ids != null && ids.length() > 0) {
            singleId = ids.optString(0);
            multi.clear();
        }
        JSONObject a = r.optJSONObject("answers");
        for (Map.Entry<String, EditText> e : blankInputs.entrySet()) {
            String v = a == null ? "" : a.optString(e.getKey(), "");
            e.getValue().setText(v);
            blanks.put(e.getKey(), v);
        }
        JSONObject m = r.optJSONObject("matches");
        for (Map.Entry<String, Spinner> e : matchSpinners.entrySet()) {
            String key = m == null ? null : m.optString(e.getKey(), null);
            int pos = 0;
            for (int i = 0; key != null && i < matchItems.size(); i++) if (matchItems.get(i).key.equals(key)) pos = i + 1;
            e.getValue().setSelection(pos, false);
            if (pos > 0) matches.put(e.getKey(), key);
        }
        JSONArray reg = r.optJSONArray("regionIds");
        for (int i = 0; reg != null && i < reg.length(); i++) regions.add(reg.optString(i));
        if (figure != null) figure.invalidate();
        if (audioInput != null) {
            audioText = r.optString("text", "");
            audioInput.setText(audioText);
        }
        JSONArray p = r.optJSONArray("placement");
        if (p != null && placement != null && p.length() == placement.length) {
            for (int i = 0; i < p.length(); i++) placement[i] = p.optInt(i);
            moved = true;
            renderJigsaw();
        }
        locked = wasLocked;
    }

    private static boolean contains(JSONArray a, String v) {
        for (int i = 0; a != null && i < a.length(); i++) if (v.equals(a.optString(i))) return true;
        return false;
    }

    /** Locks the inputs (after checking or in review). */
    public void lock() {
        locked = true;
        for (CompoundButton b : choiceButtons) b.setEnabled(false);
        for (EditText e : blankInputs.values()) e.setEnabled(false);
        for (Spinner s : matchSpinners.values()) s.setEnabled(false);
        if (audioInput != null) audioInput.setEnabled(false);
    }

    /** Shows the correct answers (practice reveal and assessment review). */
    public void showCorrect() {
        lock();
        int green = Ui.color(activity, R.color.green);
        int red = Ui.color(activity, R.color.red);
        String type = spec.optString("type");
        Set<String> correct = new HashSet<>();
        if (!spec.isNull("correctOptionId")) correct.add(spec.optString("correctOptionId"));
        JSONArray ci = spec.optJSONArray("correctOptionIds");
        for (int i = 0; ci != null && i < ci.length(); i++) correct.add(ci.optString(i));
        for (int i = 0; i < choiceButtons.size(); i++) {
            CompoundButton b = choiceButtons.get(i);
            boolean ok = correct.contains(choiceIds.get(i));
            if (ok) b.setTextColor(green);
            else if (b.isChecked()) b.setTextColor(red);
            if (ok) b.setText(b.getText() + "  ✓");
        }
        StringBuilder note = new StringBuilder();
        if ("fill_blank".equals(type)) {
            JSONArray bl = spec.optJSONArray("blanks");
            for (int i = 0; bl != null && i < bl.length(); i++) {
                JSONObject b = bl.optJSONObject(i);
                JSONArray acc = b.optJSONArray("acceptedAnswers");
                note.append("(").append(i + 1).append(") ");
                for (int k = 0; acc != null && k < acc.length(); k++) note.append(k > 0 ? " / " : "").append(acc.optString(k));
                note.append('\n');
            }
        } else if ("matching".equals(type)) {
            JSONArray pairs = spec.optJSONArray("pairs");
            for (int i = 0; pairs != null && i < pairs.length(); i++)
                note.append(pairs.optJSONObject(i).optString("left")).append("  →  ").append(pairs.optJSONObject(i).optString("right")).append('\n');
        } else if ("audio_listening".equals(type) && "text".equals(spec.optString("answerMode"))) {
            JSONArray acc = spec.optJSONArray("acceptedAnswers");
            for (int k = 0; acc != null && k < acc.length(); k++) note.append(k > 0 ? " / " : "").append(acc.optString(k));
        } else if ("jigsaw".equals(type)) {
            note.append(T.t("Correct answers")).append(": ").append(T.t("every piece in its place"));
        }
        if (figure != null) {
            figure.reveal = true;
            figure.invalidate();
        }
        if (note.length() > 0) {
            TextView t = Ui.text(activity, T.t("Correct answers") + ":\n" + note.toString().trim(), 14, green, false);
            t.setBackground(Ui.rounded(Ui.color(activity, R.color.tintGreen), dp(10)));
            t.setPadding(dp(12), dp(10), dp(12), dp(10));
            answerBox.addView(t, Ui.lpMargins(activity, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 0, 8, 0, 0));
        }
    }

    /* ---------------- figure selection ---------------- */

    private final class FigureView extends View {
        Bitmap bitmap;
        JSONArray regions;
        boolean reveal;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF dst = new RectF();

        FigureView(Context c) {
            super(c);
            setMinimumHeight(dp(160));
        }

        void setBitmap(Bitmap b) {
            bitmap = b;
            requestLayout();
            invalidate();
        }

        @Override
        protected void onMeasure(int w, int h) {
            int width = MeasureSpec.getSize(w);
            int height = bitmap == null ? dp(160) : Math.round(width * bitmap.getHeight() / (float) bitmap.getWidth());
            setMeasuredDimension(width, height);
        }

        @Override
        protected void onDraw(Canvas c) {
            if (bitmap == null) return;
            dst.set(0, 0, getWidth(), getHeight());
            c.drawBitmap(bitmap, null, dst, null);
            for (int i = 0; regions != null && i < regions.length(); i++) {
                JSONObject r = regions.optJSONObject(i);
                RectF rect = new RectF((float) r.optDouble("x") * getWidth(), (float) r.optDouble("y") * getHeight(),
                    (float) (r.optDouble("x") + r.optDouble("width")) * getWidth(), (float) (r.optDouble("y") + r.optDouble("height")) * getHeight());
                boolean on = QuestionView.this.regions.contains(r.optString("id"));
                boolean ok = reveal && r.optBoolean("correct");
                paint.setStyle(Paint.Style.FILL);
                paint.setColor(ok ? 0x5516A34A : on ? 0x552563EB : 0x18FFFFFF);
                c.drawRoundRect(rect, dp(6), dp(6), paint);
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(dp(on || ok ? 3 : 1.5f));
                paint.setColor(ok ? 0xFF16A34A : on ? 0xFF2563EB : 0xAA64748B);
                c.drawRoundRect(rect, dp(6), dp(6), paint);
                if (reveal && !r.optString("label").isEmpty()) {
                    paint.setStyle(Paint.Style.FILL);
                    paint.setTextSize(dp(13));
                    paint.setColor(0xFF111827);
                    c.drawText(r.optString("label"), rect.left + dp(4), rect.top + dp(15), paint);
                }
            }
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            if (locked || bitmap == null || e.getAction() != MotionEvent.ACTION_UP) return true;
            float x = e.getX() / getWidth();
            float y = e.getY() / getHeight();
            for (int i = regions == null ? -1 : regions.length() - 1; i >= 0; i--) {
                JSONObject r = regions.optJSONObject(i);
                if (x >= r.optDouble("x") && x <= r.optDouble("x") + r.optDouble("width") && y >= r.optDouble("y") && y <= r.optDouble("y") + r.optDouble("height")) {
                    String id = r.optString("id");
                    if (!QuestionView.this.regions.remove(id)) QuestionView.this.regions.add(id);
                    invalidate();
                    changed();
                    break;
                }
            }
            return true;
        }
    }

    /** Text with inline inputs that wraps like a sentence (fill in the blank). */
    private static final class FlowText extends ViewGroup {
        FlowText(Context c) {
            super(c);
        }

        void addText(String s) {
            for (String w : s.split("(?<=\\s)")) {
                if (w.isEmpty()) continue;
                TextView t = new TextView(getContext());
                t.setText(w);
                t.setTextSize(16);
                t.setTextColor(Ui.color(getContext(), R.color.textPrimary));
                t.setGravity(Gravity.CENTER_VERTICAL);
                addView(t);
            }
        }

        @Override
        protected void onMeasure(int wSpec, int hSpec) {
            int max = MeasureSpec.getSize(wSpec);
            int x = 0;
            int y = 0;
            int line = 0;
            for (int i = 0; i < getChildCount(); i++) {
                View c = getChildAt(i);
                c.measure(MeasureSpec.makeMeasureSpec(max, MeasureSpec.AT_MOST), MeasureSpec.UNSPECIFIED);
                if (x + c.getMeasuredWidth() > max && x > 0) {
                    x = 0;
                    y += line;
                    line = 0;
                }
                x += c.getMeasuredWidth();
                line = Math.max(line, c.getMeasuredHeight());
            }
            setMeasuredDimension(max, y + line);
        }

        @Override
        protected void onLayout(boolean changed, int l, int t, int r, int b) {
            int max = r - l;
            int x = 0;
            int y = 0;
            int line = 0;
            for (int i = 0; i < getChildCount(); i++) {
                View c = getChildAt(i);
                if (x + c.getMeasuredWidth() > max && x > 0) {
                    x = 0;
                    y += line;
                    line = 0;
                }
                line = Math.max(line, c.getMeasuredHeight());
                c.layout(x, y, x + c.getMeasuredWidth(), y + c.getMeasuredHeight());
                x += c.getMeasuredWidth();
            }
        }
    }
}
