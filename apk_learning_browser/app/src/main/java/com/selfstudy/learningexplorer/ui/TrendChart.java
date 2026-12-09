package com.selfstudy.learningexplorer.ui;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Shader;
import android.view.View;

import com.selfstudy.learningexplorer.R;

import java.util.ArrayList;
import java.util.List;

/**
 * Line chart (Results & Reports): either the learning score over time, or
 * assessment results in percent (0-100 % grid, x labels, dots) as in the
 * mockup's "Score Trend".
 */
public final class TrendChart extends View {
    private List<Double> values = new ArrayList<>();
    private List<String> labels = new ArrayList<>();
    private boolean percent;
    private final Paint line = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint grid = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint dot = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint dotRing = new Paint(Paint.ANTI_ALIAS_FLAG);

    public TrendChart(Context c) {
        super(c);
        line.setStyle(Paint.Style.STROKE);
        line.setStrokeWidth(Ui.dp(c, 2.5f));
        line.setStrokeJoin(Paint.Join.ROUND);
        line.setColor(Ui.color(c, R.color.primary));
        text.setTextSize(Ui.dp(c, 11));
        text.setColor(Ui.color(c, R.color.textSecondary));
        grid.setColor(Ui.color(c, R.color.divider));
        grid.setStrokeWidth(1);
        dot.setColor(Ui.color(c, R.color.primary));
        dotRing.setColor(Ui.color(c, R.color.surface));
    }

    /** Learning score values (automatic range). */
    public void setValues(List<Integer> v) {
        values = new ArrayList<>();
        for (Integer i : v) values.add((double) i);
        labels = new ArrayList<>();
        percent = false;
        invalidate();
    }

    /** Percentages with their x labels (0-100 % axis). */
    public void setPercentValues(List<Double> v, List<String> xLabels) {
        values = new ArrayList<>(v);
        labels = new ArrayList<>(xLabels);
        percent = true;
        invalidate();
    }

    @Override
    protected void onMeasure(int w, int h) {
        setMeasuredDimension(MeasureSpec.getSize(w), Ui.dp(getContext(), 180));
    }

    @Override
    protected void onDraw(Canvas c) {
        Context ctx = getContext();
        if (values.isEmpty()) {
            c.drawText(T.t("No results yet"), Ui.dp(ctx, 8), getHeight() / 2f, text);
            return;
        }
        double min;
        double max;
        if (percent) {
            min = 0;
            max = 100;
        } else {
            min = Double.MAX_VALUE;
            max = -Double.MAX_VALUE;
            for (double v : values) {
                min = Math.min(min, v);
                max = Math.max(max, v);
            }
            min = Math.floor((min - 20) / 50.0) * 50;
            max = Math.ceil((max + 20) / 50.0) * 50;
            if (max == min) max = min + 50;
        }
        float left = Ui.dp(ctx, percent ? 40 : 34);
        float right = getWidth() - Ui.dp(ctx, 12);
        float top = Ui.dp(ctx, 12);
        float bottom = getHeight() - Ui.dp(ctx, labels.isEmpty() ? 12 : 24);
        int steps = percent ? 5 : 2;
        for (int k = 0; k <= steps; k++) {
            float y = bottom - (bottom - top) * k / (float) steps;
            c.drawLine(left, y, right, y, grid);
            String l = percent ? (int) (min + (max - min) * k / steps) + "%" : String.valueOf((int) (min + (max - min) * k / steps));
            c.drawText(l, 0, y + Ui.dp(ctx, 4), text);
        }
        Path p = new Path();
        Path area = new Path();
        int n = values.size();
        float[] xs = new float[n];
        float[] ys = new float[n];
        for (int i = 0; i < n; i++) {
            xs[i] = n == 1 ? (left + right) / 2 : left + Ui.dp(ctx, 8) + (right - left - Ui.dp(ctx, 16)) * i / (n - 1f);
            ys[i] = (float) (bottom - (bottom - top) * (values.get(i) - min) / (max - min));
            if (i == 0) {
                p.moveTo(xs[i], ys[i]);
                area.moveTo(xs[i], bottom);
            }
            p.lineTo(xs[i], ys[i]);
            area.lineTo(xs[i], ys[i]);
            if (i == n - 1) {
                area.lineTo(xs[i], bottom);
                area.close();
            }
        }
        int primary = Ui.color(ctx, R.color.primary);
        fill.setShader(new LinearGradient(0, top, 0, bottom, (primary & 0x00FFFFFF) | 0x55000000, (primary & 0x00FFFFFF) | 0x08000000, Shader.TileMode.CLAMP));
        c.drawPath(area, fill);
        c.drawPath(p, line);
        for (int i = 0; i < n; i++) {
            c.drawCircle(xs[i], ys[i], Ui.dp(ctx, 5), dot);
            c.drawCircle(xs[i], ys[i], Ui.dp(ctx, 2.2f), dotRing);
            if (!percent) c.drawText(String.valueOf(values.get(i).intValue()), xs[i] - Ui.dp(ctx, 9), ys[i] - Ui.dp(ctx, 8), text);
            if (i < labels.size()) {
                String l = labels.get(i);
                c.drawText(l, xs[i] - text.measureText(l) / 2, getHeight() - Ui.dp(ctx, 6), text);
            }
        }
    }
}
