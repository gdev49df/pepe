package dev.gdev.exclusivemenu.core;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** Collects textured quads in window pixels. The game (or a test) draws the batches in order. */
public final class Painter {
	/** Neighbouring quads with the same texture. A quad is 4 corners: x, y, u, v and a colour each. */
	public static final class Batch {
		public final String texture;
		public float[] data = new float[16 * 32];
		public int[] colors = new int[4 * 32];
		public int quads;

		Batch(String texture) {
			this.texture = texture;
		}
	}

	private final List<Batch> batches = new ArrayList<>();
	private Batch current;

	public List<Batch> batches() {
		return batches;
	}

	public void quad(String texture,
			double x0, double y0, float u0, float v0, int c0,
			double x1, double y1, float u1, float v1, int c1,
			double x2, double y2, float u2, float v2, int c2,
			double x3, double y3, float u3, float v3, int c3) {
		if (((c0 | c1 | c2 | c3) >>> 24) == 0) return;
		double area = (x2 - x0) * (y3 - y1) - (x3 - x1) * (y2 - y0);
		if (area > 0) { // the game hides quads that face away, so all of them get the same direction
			quad(texture, x0, y0, u0, v0, c0, x3, y3, u3, v3, c3, x2, y2, u2, v2, c2, x1, y1, u1, v1, c1);
			return;
		}
		if (current == null || !current.texture.equals(texture)) {
			current = new Batch(texture);
			batches.add(current);
		}
		Batch b = current;
		if (b.quads * 4 == b.colors.length) {
			b.data = Arrays.copyOf(b.data, b.data.length * 2);
			b.colors = Arrays.copyOf(b.colors, b.colors.length * 2);
		}
		int d = b.quads * 16;
		int c = b.quads * 4;
		put(b, d, c, x0, y0, u0, v0, c0);
		put(b, d + 4, c + 1, x1, y1, u1, v1, c1);
		put(b, d + 8, c + 2, x2, y2, u2, v2, c2);
		put(b, d + 12, c + 3, x3, y3, u3, v3, c3);
		b.quads++;
	}

	private static void put(Batch b, int d, int c, double x, double y, float u, float v, int color) {
		b.data[d] = (float) x;
		b.data[d + 1] = (float) y;
		b.data[d + 2] = u;
		b.data[d + 3] = v;
		b.colors[c] = color;
	}

	/** A picture in an upright rectangle. */
	public void image(String texture, double x, double y, double w, double h, float u0, float v0, float u1, float v1, int color) {
		quad(texture, x, y, u0, v0, color, x, y + h, u0, v1, color, x + w, y + h, u1, v1, color, x + w, y, u1, v0, color);
	}

	/** A rectangle with its own colour in every corner: top left, bottom left, bottom right, top right. */
	public void gradient(double x, double y, double w, double h, int tl, int bl, int br, int tr) {
		float u = Sheet.whiteU;
		float v = Sheet.whiteV;
		quad(Sheet.UI, x, y, u, v, tl, x, y + h, u, v, bl, x + w, y + h, u, v, br, x + w, y, u, v, tr);
	}

	/** A rectangle with round corners and smooth edges. */
	public void round(double x, double y, double w, double h, double r, int color) {
		ring(x, y, w, h, r, -1, color);
	}

	/** The outline of a rounded rectangle. */
	public void outline(double x, double y, double w, double h, double r, double width, int color) {
		ring(x, y, w, h, r, width, color);
	}

	private void ring(double x, double y, double w, double h, double r, double width, int color) {
		r = Math.min(r, Math.min(w, h) / 2);
		int steps = Math.max(4, Math.min(14, (int) Math.ceil(r / 2.5)));
		int n = (steps + 1) * 4;
		double[] nx = new double[n];
		double[] ny = new double[n];
		double[] cx = new double[n];
		double[] cy = new double[n];
		for (int i = 0; i < n; i++) {
			int corner = i / (steps + 1);
			double a = Math.PI / 2 * (corner + (double) (i % (steps + 1)) / steps);
			nx[i] = Math.cos(a);
			ny[i] = Math.sin(a);
			cx[i] = corner == 0 || corner == 3 ? x + w - r : x + r;
			cy[i] = corner < 2 ? y + h - r : y + r;
		}
		int clear = color & 0xFFFFFF;
		if (width < 0) {
			double mx = x + w / 2;
			double my = y + h / 2;
			float u = Sheet.whiteU;
			float v = Sheet.whiteV;
			double in = r - 0.5;
			for (int i = 0; i < n; i++) {
				int j = (i + 1) % n;
				quad(Sheet.UI, mx, my, u, v, color, cx[i] + nx[i] * in, cy[i] + ny[i] * in, u, v, color,
						cx[j] + nx[j] * in, cy[j] + ny[j] * in, u, v, color, mx, my, u, v, color);
			}
			band(cx, cy, nx, ny, r - 0.5, r + 0.5, color, clear);
		} else {
			band(cx, cy, nx, ny, r + 0.5, r - 0.5, clear, color);
			if (width > 1) band(cx, cy, nx, ny, r - 0.5, r - width + 0.5, color, color);
			band(cx, cy, nx, ny, r - width + 0.5, r - width - 0.5, color, clear);
		}
	}

	private void band(double[] cx, double[] cy, double[] nx, double[] ny, double a, double b, int ca, int cb) {
		float u = Sheet.whiteU;
		float v = Sheet.whiteV;
		for (int i = 0; i < cx.length; i++) {
			int j = (i + 1) % cx.length;
			quad(Sheet.UI, cx[i] + nx[i] * a, cy[i] + ny[i] * a, u, v, ca, cx[i] + nx[i] * b, cy[i] + ny[i] * b, u, v, cb,
					cx[j] + nx[j] * b, cy[j] + ny[j] * b, u, v, cb, cx[j] + nx[j] * a, cy[j] + ny[j] * a, u, v, ca);
		}
	}

	public void icon(String name, double cx, double cy, double size, int color) {
		Sheet.Sprite s = Sheet.icon(name, size);
		double h = size * s.h() / s.w();
		image(Sheet.UI, cx - size / 2, cy - h / 2, size, h, s.u0(), s.v0(), s.u1(), s.v1(), color);
	}

	/** Draws one line and returns its width. `y` is the baseline. */
	public double text(String text, double x, double y, double size, int weight, int color) {
		Sheet.Font font = Sheet.font(weight, size);
		double k = size / font.size;
		double at = Math.round(x);
		double base = Math.round(y);
		for (int i = 0; i < text.length(); i++) {
			Sheet.Glyph g = font.glyphs.get(text.charAt(i));
			if (g == null) {
				at += font.space * k;
				continue;
			}
			image(Sheet.UI, at + g.dx() * k, base + g.dy() * k, g.w() * k, g.h() * k, g.u0(), g.v0(), g.u1(), g.v1(), color);
			at += (g.advance() + (weight >= 800 ? -0.03 * font.size : 0)) * k;
		}
		return at - x;
	}

	public static double width(String text, double size, int weight) {
		Sheet.Font font = Sheet.font(weight, size);
		double sum = 0;
		for (int i = 0; i < text.length(); i++) {
			Sheet.Glyph g = font.glyphs.get(text.charAt(i));
			sum += g == null ? font.space : g.advance() + (weight >= 800 ? -0.03 * font.size : 0);
		}
		return sum * size / font.size;
	}

	public static int alpha(int rgb, double a) {
		return (int) Math.round(Math.max(0, Math.min(1, a)) * 255) << 24 | rgb & 0xFFFFFF;
	}

	public static int mix(int a, int b, double t) {
		int r = 0;
		for (int s = 0; s < 32; s += 8) {
			int p = a >>> s & 255;
			int q = b >>> s & 255;
			r |= (int) Math.round(p + (q - p) * t) << s;
		}
		return r;
	}

	/** Darkens a tint; `k` is the light from 0 to 1. */
	public static int shade(int rgb, double k, double a) {
		int r = (int) Math.min(255, (rgb >> 16 & 255) * k);
		int g = (int) Math.min(255, (rgb >> 8 & 255) * k);
		int b = (int) Math.min(255, (rgb & 255) * k);
		return alpha(r << 16 | g << 8 | b, a);
	}
}
