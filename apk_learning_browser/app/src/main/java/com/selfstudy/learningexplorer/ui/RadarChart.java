package com.selfstudy.learningexplorer.ui;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.view.View;

import com.selfstudy.learningexplorer.R;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Ability evaluation (Results & Reports): a radar chart of the category percentages, labelled "Name (85%)". */
public final class RadarChart extends View {
    private final List<String> names = new ArrayList<>();
    private final List<Double> values = new ArrayList<>();
    private final Paint web = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint area = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint edge = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint dot = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint label = new Paint(Paint.ANTI_ALIAS_FLAG);

    public RadarChart(Context c) {
        super(c);
        web.setStyle(Paint.Style.STROKE);
        web.setStrokeWidth(1);
        web.setColor(Ui.color(c, R.color.divider));
        int primary = Ui.color(c, R.color.primary);
        area.setColor((primary & 0x00FFFFFF) | 0x80000000);
        edge.setStyle(Paint.Style.STROKE);
        edge.setStrokeWidth(Ui.dp(c, 2));
        edge.setColor(primary);
        dot.setColor(primary);
        label.setTextSize(Ui.dp(c, 11));
        label.setColor(Ui.color(c, R.color.textPrimary));
    }

    public void setValues(Map<String, Double> abilities) {
        names.clear();
        values.clear();
        for (Map.Entry<String, Double> e : abilities.entrySet()) {
            names.add(T.t(e.getKey()));
            values.add(e.getValue());
        }
        invalidate();
    }

    @Override
    protected void onMeasure(int w, int h) {
        setMeasuredDimension(MeasureSpec.getSize(w), Ui.dp(getContext(), 230));
    }

    @Override
    protected void onDraw(Canvas c) {
        int n = names.size();
        if (n == 0) {
            label.setColor(Ui.color(getContext(), R.color.textSecondary));
            c.drawText(T.t("No results yet"), Ui.dp(getContext(), 8), getHeight() / 2f, label);
            return;
        }
        // At least three axes so the shape is an area (one or two abilities are repeated as empty axes).
        int axes = Math.max(3, n);
        float cx = getWidth() / 2f;
        float cy = getHeight() / 2f + Ui.dp(getContext(), 4);
        float r = Math.min(getWidth() / 2f - Ui.dp(getContext(), 74), getHeight() / 2f - Ui.dp(getContext(), 40));
        for (int ring = 1; ring <= 4; ring++) {
            Path p = new Path();
            for (int i = 0; i < axes; i++) {
                float[] pt = point(cx, cy, r * ring / 4f, i, axes);
                if (i == 0) p.moveTo(pt[0], pt[1]);
                else p.lineTo(pt[0], pt[1]);
            }
            p.close();
            c.drawPath(p, web);
        }
        Path shape = new Path();
        for (int i = 0; i < axes; i++) {
            float[] o = point(cx, cy, r, i, axes);
            c.drawLine(cx, cy, o[0], o[1], web);
            double v = i < n ? Math.max(0, Math.min(100, values.get(i))) : 0;
            float[] pt = point(cx, cy, (float) (r * v / 100), i, axes);
            if (i == 0) shape.moveTo(pt[0], pt[1]);
            else shape.lineTo(pt[0], pt[1]);
        }
        shape.close();
        c.drawPath(shape, area);
        c.drawPath(shape, edge);
        for (int i = 0; i < n; i++) {
            float[] pt = point(cx, cy, (float) (r * Math.max(0, Math.min(100, values.get(i))) / 100), i, axes);
            c.drawCircle(pt[0], pt[1], Ui.dp(getContext(), 3.5f), dot);
            float[] lp = point(cx, cy, r + Ui.dp(getContext(), 14), i, axes);
            List<String> lines = wrap(names.get(i) + " (" + Ui.num(values.get(i)) + "%)", Ui.dp(getContext(), 92));
            float w = 0;
            for (String l : lines) w = Math.max(w, label.measureText(l));
            float lineH = Ui.dp(getContext(), 13);
            float x = lp[0] < cx - 4 ? lp[0] - w : lp[0] > cx + 4 ? lp[0] : lp[0] - w / 2;
            x = Math.max(0, Math.min(getWidth() - w, x));
            float y = lp[1] < cy ? lp[1] - lineH * (lines.size() - 1) - Ui.dp(getContext(), 2) : lp[1] + Ui.dp(getContext(), 6);
            for (int k = 0; k < lines.size(); k++) c.drawText(lines.get(k), x, y + k * lineH, label);
        }
    }

    /** Splits a label into lines of at most {@code maxPx} (by words; at most three lines). */
    private List<String> wrap(String text, float maxPx) {
        List<String> out = new ArrayList<>();
        StringBuilder line = new StringBuilder();
        for (String w : text.split(" ")) {
            String next = line.length() == 0 ? w : line + " " + w;
            if (label.measureText(next) > maxPx && line.length() > 0) {
                out.add(line.toString());
                line = new StringBuilder(w);
            } else line = new StringBuilder(next);
        }
        if (line.length() > 0) out.add(line.toString());
        while (out.size() > 3) {
            out.set(2, out.get(2) + " " + out.remove(3));
        }
        return out;
    }

    private static float[] point(float cx, float cy, float r, int i, int n) {
        double a = -Math.PI / 2 + 2 * Math.PI * i / n;
        return new float[] {(float) (cx + r * Math.cos(a)), (float) (cy + r * Math.sin(a))};
    }
}
