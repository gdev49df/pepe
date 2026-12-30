package dev.gdev.exclusivemenu.core;

import java.util.ArrayList;
import java.util.List;

/** Small 3D bodies that are drawn as flat quads: the player and the floating items. */
final class Solid {
	static final String SKIN = "@skin";
	/** Direction to the light: left, up, towards the viewer. */
	private static final double LX = -0.52;
	private static final double LY = 0.62;
	private static final double LZ = 0.59;

	private final Painter p;
	/** Centre on the screen, pixels per unit, distance of the eye in units. */
	double x;
	double y;
	double scale = 1;
	double eye = 200;
	int tint = 0xFFFFFF;
	double alpha = 1;
	double dark = 0;

	Solid(Painter p) {
		this.p = p;
	}

	/** Row-major 3x4 matrix: rotation and shift. x goes right, y up, z to the viewer. */
	static double[] identity() {
		return new double[] {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0};
	}

	static double[] mul(double[] a, double[] b) {
		double[] r = new double[12];
		for (int i = 0; i < 3; i++) {
			for (int j = 0; j < 4; j++) {
				r[i * 4 + j] = a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j] + (j == 3 ? a[i * 4 + 3] : 0);
			}
		}
		return r;
	}

	static double[] move(double x, double y, double z) {
		return new double[] {1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z};
	}

	static double[] rotX(double a) {
		double c = Math.cos(a);
		double s = Math.sin(a);
		return new double[] {1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0};
	}

	static double[] rotY(double a) {
		double c = Math.cos(a);
		double s = Math.sin(a);
		return new double[] {c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0};
	}

	static double[] rotZ(double a) {
		double c = Math.cos(a);
		double s = Math.sin(a);
		return new double[] {c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0};
	}

	private record Face(double depth, double[] xy, float[] uv, int color) {}

	/** Four corners in the order top left, bottom left, bottom right, top right, seen from outside. */
	private Face face(double[] m, double[] c, float u0, float v0, float u1, float v1, boolean back, double extra) {
		double[] w = new double[12];
		for (int i = 0; i < 4; i++) {
			for (int r = 0; r < 3; r++) w[i * 3 + r] = m[r * 4] * c[i * 3] + m[r * 4 + 1] * c[i * 3 + 1] + m[r * 4 + 2] * c[i * 3 + 2] + m[r * 4 + 3];
		}
		double[] s = new double[8];
		double depth = 0;
		for (int i = 0; i < 4; i++) {
			double k = eye / (eye - w[i * 3 + 2]);
			s[i * 2] = x + w[i * 3] * scale * k;
			s[i * 2 + 1] = y - w[i * 3 + 1] * scale * k;
			depth += w[i * 3 + 2] / 4;
		}
		double area = (s[4] - s[0]) * (s[7] - s[3]) - (s[6] - s[2]) * (s[5] - s[1]);
		boolean facing = area < 0;
		if (facing == back) return null;
		double ax = w[3] - w[0];
		double ay = w[4] - w[1];
		double az = w[5] - w[2];
		double bx = w[9] - w[0];
		double by = w[10] - w[1];
		double bz = w[11] - w[2];
		double nx = ay * bz - az * by;
		double ny = az * bx - ax * bz;
		double nz = ax * by - ay * bx;
		double len = Math.max(1e-9, Math.sqrt(nx * nx + ny * ny + nz * nz));
		double lit = (nx * LX + ny * LY + nz * LZ) / len;
		double shade = (0.60 + 0.44 * Math.max(0, lit) - 0.10 * Math.max(0, -lit)) * extra * (1 - dark);
		return new Face(depth, s, new float[] {u0, v0, u0, v1, u1, v1, u1, v0}, Painter.shade(tint, Math.min(1, shade), alpha));
	}

	private void draw(String texture, List<Face> faces) {
		faces.sort((a, b) -> Double.compare(a.depth, b.depth));
		for (Face f : faces) {
			double[] s = f.xy;
			float[] t = f.uv;
			p.quad(texture, s[0], s[1], t[0], t[1], f.color, s[2], s[3], t[2], t[3], f.color,
					s[4], s[5], t[4], t[5], f.color, s[6], s[7], t[6], t[7], f.color);
		}
	}

	/** A box of the player model. (x0, y0, z0) is the lower left back corner, `u`, `v` its place in the skin. */
	private void box(double[] m, int u, int v, int w, int h, int d, double x0, double y0, double z0, double grow, boolean back) {
		double x1 = x0 + w + grow;
		double y1 = y0 + h + grow;
		double z1 = z0 + d + grow;
		x0 -= grow;
		y0 -= grow;
		z0 -= grow;
		List<Face> faces = new ArrayList<>(6);
		add(faces, m, new double[] {x0, y1, z1, x0, y0, z1, x1, y0, z1, x1, y1, z1}, u + d, v + d, w, h, back); // front
		add(faces, m, new double[] {x1, y1, z0, x1, y0, z0, x0, y0, z0, x0, y1, z0}, u + d + w + d, v + d, w, h, back); // back
		add(faces, m, new double[] {x0, y1, z0, x0, y0, z0, x0, y0, z1, x0, y1, z1}, u, v + d, d, h, back); // the player's right
		add(faces, m, new double[] {x1, y1, z1, x1, y0, z1, x1, y0, z0, x1, y1, z0}, u + d + w, v + d, d, h, back); // left
		add(faces, m, new double[] {x0, y1, z0, x0, y1, z1, x1, y1, z1, x1, y1, z0}, u + d, v, w, d, back); // top
		add(faces, m, new double[] {x0, y0, z1, x0, y0, z0, x1, y0, z0, x1, y0, z1}, u + d + w, v, w, d, back); // bottom
		draw(SKIN, faces);
	}

	private void add(List<Face> faces, double[] m, double[] c, int u, int v, int w, int h, boolean back) {
		float e = 0.01F; // stay inside the own pixels
		Face f = face(m, c, (u + e) / 64F, (v + e) / 64F, (u + w - e) / 64F, (v + h - e) / 64F, back, 1);
		if (f != null) faces.add(f);
	}

	private void part(double[] m, int u, int v, int ou, int ov, int w, int h, int d, double x0, double y0, double z0, double grow) {
		box(m, ou, ov, w, h, d, x0, y0, z0, grow, true);
		box(m, u, v, w, h, d, x0, y0, z0, 0, false);
		box(m, ou, ov, w, h, d, x0, y0, z0, grow, false);
	}

	/**
	 * The player: 32 units tall, feet at the centre.
	 *
	 * @param time seconds, for breathing
	 * @param wave from 0 to 1, a raised and waving hand
	 * @param jump units above the ground
	 */
	void player(boolean slim, double yaw, double headYaw, double headPitch, double time, double wave, double jump) {
		int aw = slim ? 3 : 4;
		double breath = Math.sin(time * 1.7);
		double[] body = mul(rotX(0.085), mul(move(0, jump, 0), rotY(yaw)));
		double legs = jump > 0.1 ? 0.35 : 0;
		double[] rightLeg = mul(body, mul(move(-2, 12, 0), rotX(legs)));
		double[] leftLeg = mul(body, mul(move(2, 12, 0), rotX(-legs)));
		double[] chest = mul(body, move(0, breath * 0.10, 0));
		double sway = 0.05 + 0.025 * Math.sin(time * 1.3);
		double[] rightArm = mul(chest, mul(move(-5, 22, 0), mul(rotZ(-sway - wave * (2.55 + 0.32 * Math.sin(time * 11))), rotX(0.05 * breath))));
		double[] leftArm = mul(chest, mul(move(5, 22, 0), mul(rotZ(sway + jump * 0.10), rotX(-0.05 * breath))));
		double[] head = mul(chest, mul(move(0, 24, 0), mul(rotY(headYaw), rotX(headPitch))));

		if (yaw > 0) {
			part(leftLeg, 16, 48, 0, 48, 4, 12, 4, -2, -12, -2, 0.25);
			part(rightLeg, 0, 16, 0, 32, 4, 12, 4, -2, -12, -2, 0.25);
		} else {
			part(rightLeg, 0, 16, 0, 32, 4, 12, 4, -2, -12, -2, 0.25);
			part(leftLeg, 16, 48, 0, 48, 4, 12, 4, -2, -12, -2, 0.25);
		}
		// yaw > 0 turns the player's front to the right of the screen: his left arm is then farther away
		if (yaw > 0) part(leftArm, 32, 48, 48, 48, aw, 12, 4, -1, -10, -2, 0.25);
		else part(rightArm, 40, 16, 40, 32, aw, 12, 4, 1 - aw, -10, -2, 0.25);
		part(chest, 16, 16, 16, 32, 8, 12, 4, -4, 12, -2, 0.27);
		if (yaw > 0) part(rightArm, 40, 16, 40, 32, aw, 12, 4, 1 - aw, -10, -2, 0.25);
		else part(leftArm, 32, 48, 48, 48, aw, 12, 4, -1, -10, -2, 0.25);
		part(head, 0, 0, 32, 0, 8, 8, 8, -4, 0, -4, 0.5);
	}

	/** A pixel item with thickness, 16 units wide. */
	void item(Sheet.Item item, double[] m, double depth) {
		List<Face> sides = new ArrayList<>();
		double h = depth / 2;
		for (int py = 0; py < 16; py++) {
			for (int px = 0; px < 16; px++) {
				if (!item.solid(px, py)) continue;
				double l = px - 8;
				double r = l + 1;
				double t = 8 - py;
				double b = t - 1;
				float u0 = item.u(px + 0.3);
				float u1 = item.u(px + 0.7);
				float v0 = item.v(py + 0.3);
				float v1 = item.v(py + 0.7);
				if (!item.solid(px - 1, py)) side(sides, m, new double[] {l, t, -h, l, b, -h, l, b, h, l, t, h}, u0, v0, u1, v1);
				if (!item.solid(px + 1, py)) side(sides, m, new double[] {r, t, h, r, b, h, r, b, -h, r, t, -h}, u0, v0, u1, v1);
				if (!item.solid(px, py - 1)) side(sides, m, new double[] {l, t, -h, l, t, h, r, t, h, r, t, -h}, u0, v0, u1, v1);
				if (!item.solid(px, py + 1)) side(sides, m, new double[] {l, b, h, l, b, -h, r, b, -h, r, b, h}, u0, v0, u1, v1);
			}
		}
		draw(Sheet.ART, sides);
		List<Face> flat = new ArrayList<>(2);
		float e = 0.01F;
		side(flat, m, new double[] {-8, 8, h, -8, -8, h, 8, -8, h, 8, 8, h}, item.u(e), item.v(e), item.u(16 - e), item.v(16 - e));
		side(flat, m, new double[] {8, 8, -h, 8, -8, -h, -8, -8, -h, -8, 8, -h}, item.u(16 - e), item.v(e), item.u(e), item.v(16 - e));
		draw(Sheet.ART, flat);
	}

	private void side(List<Face> faces, double[] m, double[] c, float u0, float v0, float u1, float v1) {
		Face f = face(m, c, u0, v0, u1, v1, false, 1);
		if (f != null) faces.add(f);
	}

	/** A flat picture that shows both of its sides: leaves and petals. */
	void leaf(Sheet.Item item, double[] m) {
		double[] c = {-8, 8, 0, -8, -8, 0, 8, -8, 0, 8, 8, 0};
		float e = 0.01F;
		Face f = face(m, c, item.u(e), item.v(e), item.u(16 - e), item.v(16 - e), false, 1.45);
		if (f == null) f = face(m, c, item.u(e), item.v(e), item.u(16 - e), item.v(16 - e), true, 1.25);
		if (f != null) draw(Sheet.ART, new ArrayList<>(List.of(f)));
	}
}
