package dev.gdev.exclusivemenu.core;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;

/** The whole main menu: the scene, the character, the buttons. Knows nothing about Minecraft itself. */
public final class Menu {
	private static final int VIOLET = 0x6246E3;
	private static final int PANEL = 0x0E0D16;
	private static final double CHANGE_SECONDS = 1.5;
	/** The place of the feet in the hill picture and one unit of the player model (1/32 of him), in shares of the picture. */
	private static final double FEET_X = 0.5541;
	private static final double FEET_Y = 0.7875;
	private static final double UNIT = 0.01025;
	private static final String[] MONTHS = {"января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"};
	private static final String[] MONTHS_EN = {"January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"};

	/** Item, place next to the player (in his heights, y up), size, turning speed, behind the player. */
	private record Floating(String item, double x, double y, double size, double speed, boolean behind) {}

	private static final Floating[] FLOATING = {
		new Floating("gem", -0.86, 0.98, 1.15, 0.7, true),
		new Floating("helmet", -0.50, 1.34, 1.0, -0.5, true),
		new Floating("heart", 0.44, 1.08, 0.8, 0.8, true),
		new Floating("sword", -1.18, 0.50, 1.3, 0.45, false),
		new Floating("potion", 0.82, 0.70, 0.95, -0.7, false),
		new Floating("crown", 0.10, 1.50, 1.0, 0.6, true),
		new Floating("pick", -0.66, 0.28, 0.9, -0.55, false),
	};

	private static final class Flake {
		Scene.Weather kind;
		double x;
		double y;
		double z;
		double vx;
		double vy;
		double spin;
		double angle;
		double phase;
		double age;
		double fade = 1;
		int color;
	}

	private record Zone(String id, double x, double y, double w, double h, Runnable action) {
		boolean contains(double mx, double my) {
			return mx >= x && my >= y && mx < x + w && my < y + h;
		}
	}

	private record MainButton(Host.Action action, String icon, String ru, String en) {}

	private final Host host;
	private final Random random = new Random();
	private final List<Flake> flakes = new ArrayList<>();
	private final Map<String, Double> hover = new HashMap<>();
	private final double[] push = new double[FLOATING.length * 2];
	private List<Zone> zones = new ArrayList<>();
	private Scene scene;
	private Scene before;
	private double change = 1; // 0 to 1, how far the new scene has spread
	private double time;
	private double open; // seconds since the menu was opened
	private double lookX;
	private double lookY;
	private double waveLeft;
	private double waveTotal = 1;
	private int focus = -1;
	private boolean ru = true;
	private Painter p;
	private double w;
	private double h;
	private double s; // pixels per layout unit

	public Menu(Host host, Scene scene) {
		this.host = host;
		this.scene = scene;
		this.before = scene;
		waveTotal = 2.2;
		waveLeft = 3.2; // says hello after the menu has appeared
	}

	public Scene scene() {
		return scene;
	}

	/** Shows the entrance again, for example after closing the settings. */
	public void reopen() {
		open = 0;
		focus = -1;
	}

	public void select(Scene next) {
		if (next == scene || change < 0.55) return;
		host.prepare(next.far());
		host.prepare(next.hill());
		before = scene;
		scene = next;
		change = 0;
		waveTotal = 1.4;
		waveLeft = 1.4;
		host.saveScene(next);
	}

	// ------------------------------------------------------------------ input

	/** Mouse in window pixels. Returns true when something was pressed. */
	public boolean press(double mx, double my) {
		for (int i = zones.size() - 1; i >= 0; i--) {
			Zone zone = zones.get(i);
			if (zone.contains(mx, my)) {
				host.click();
				zone.action.run();
				return true;
			}
		}
		return false;
	}

	/** Moves the keyboard selection through the buttons. */
	public void moveFocus(int step) {
		int n = buttons().size();
		focus = focus < 0 ? (step > 0 ? 0 : n - 1) : Math.floorMod(focus + step, n);
	}

	public boolean pressFocused() {
		if (focus < 0) return false;
		host.click();
		host.run(buttons().get(focus).action);
		return true;
	}

	public void moveScene(int step) {
		Scene[] all = Scene.values();
		select(all[Math.floorMod(scene.ordinal() + step, all.length)]);
	}

	private List<MainButton> buttons() {
		List<MainButton> list = new ArrayList<>();
		list.add(new MainButton(Host.Action.SOLO, "solo", "Одиночная игра", "Singleplayer"));
		list.add(new MainButton(Host.Action.MULTI, "multi", "Сетевая игра", "Multiplayer"));
		if (host.hasMods()) list.add(new MainButton(Host.Action.MODS, "mods", "Моды", "Mods"));
		list.add(new MainButton(Host.Action.SETTINGS, "settings", "Настройки", "Options"));
		list.add(new MainButton(Host.Action.QUIT, "quit", "Выход", "Quit"));
		return list;
	}

	// ------------------------------------------------------------------ frame

	public void frame(Painter painter, double width, double height, double mx, double my, double dt) {
		p = painter;
		w = width;
		h = height;
		s = Math.max(0.62, Math.min(h / 1080, w / 1560));
		dt = Math.min(dt, 0.05);
		time += dt;
		open += dt;
		change = Math.min(1, change + dt / CHANGE_SECONDS);
		waveLeft = Math.max(0, waveLeft - dt);
		ru = host.russian();
		double follow = 1 - Math.exp(-dt * 6);
		lookX += (clamp(mx / w * 2 - 1, -1, 1) - lookX) * follow;
		lookY += (clamp(my / h * 2 - 1, -1, 1) - lookY) * follow;
		zones = new ArrayList<>();
		Map<String, Boolean> hot = new HashMap<>();

		double enter = ease(open / 1.1);
		double zoom = 1.065 + 0.05 * (1 - enter);
		double pw = Math.max(w, h * 16 / 9) * zoom;
		double ph = pw * 9 / 16;
		double px = (w - pw) / 2;
		double py = h - ph + ph * 0.028;
		double feetX = px + pw * FEET_X - lookX * 15 * s;
		double feetY = py + ph * FEET_Y - lookY * 7 * s;

		sky();
		plate(false, px - lookX * 5 * s, py - lookY * 3 * s, pw, ph, feetX, feetY);
		mist(ph, py);
		plate(true, px - lookX * 15 * s, py - lookY * 7 * s, pw, ph, feetX, feetY);
		weather(dt, false);
		character(feetX, feetY, ph, mx, my, dt);
		weather(dt, true);
		if (change < 1) front(feetX, feetY);

		// darker edges, so that the text is easy to read on every scene
		p.gradient(0, 0, w * 0.40, h, 0x8C07060F, 0x9E07060F, 0x0007060F, 0x0007060F);
		p.gradient(0, 0, w, h * 0.17, 0x7007060F, 0x0007060F, 0x0007060F, 0x7007060F);
		p.gradient(0, h * 0.78, w, h * 0.22, 0x0007060F, 0x9807060F, 0x9807060F, 0x0007060F);

		column(mx, my, hot);
		header(mx, my, hot);
		footer(mx, my, hot);
		for (Map.Entry<String, Double> e : hover.entrySet()) {
			double goal = hot.getOrDefault(e.getKey(), false) ? 1 : 0;
			e.setValue(e.getValue() + (goal - e.getValue()) * (1 - Math.exp(-dt * 14)));
		}
		for (String id : hot.keySet()) hover.putIfAbsent(id, 0.0);
		double cover = 1 - clamp(open / 0.5, 0, 1);
		if (cover > 0) p.gradient(0, 0, w, h, Painter.alpha(0x07060F, cover), Painter.alpha(0x07060F, cover), Painter.alpha(0x07060F, cover), Painter.alpha(0x07060F, cover));
	}

	private static double clamp(double v, double a, double b) {
		return Math.max(a, Math.min(b, v));
	}

	private static double ease(double t) {
		t = clamp(t, 0, 1);
		return 1 - Math.pow(1 - t, 3);
	}

	private static double smooth(double t) {
		t = clamp(t, 0, 1);
		return t * t * (3 - 2 * t);
	}

	private int tone(int from, int to) {
		return Painter.mix(from, to, smooth(change));
	}

	private double blend(double from, double to) {
		return from + (to - from) * smooth(change);
	}

	/** How visible a scene is in the sky, where the change is a simple fade. */
	private double presence(Scene which) {
		double t = smooth(change);
		return (scene == which ? t : 0) + (before == which ? 1 - t : 0);
	}

	// ------------------------------------------------------------------ scenery

	private void sky() {
		int top = 0xFF000000 | tone(before.top, scene.top);
		int middle = 0xFF000000 | tone(before.middle, scene.middle);
		int low = 0xFF000000 | tone(before.horizon, scene.horizon);
		p.gradient(0, 0, w, h * 0.27, top, middle, middle, top);
		p.gradient(0, h * 0.27, w, h * 0.25, middle, low, low, middle);
		p.gradient(0, h * 0.52, w, h * 0.48, low, low, low, low);

		double space = presence(Scene.SPACE);
		if (space > 0) {
			Random fixed = new Random(5);
			Sheet.Sprite dot = Sheet.sprite("dot");
			for (int i = 0; i < 230; i++) {
				double x = fixed.nextDouble() * w - lookX * 3 * s;
				double y = Math.pow(fixed.nextDouble(), 1.2) * h * 0.72;
				double size = (1.6 + 4.4 * Math.pow(fixed.nextDouble(), 5)) * s;
				double shine = 0.45 + 0.55 * Math.sin(time * (0.6 + 2 * fixed.nextDouble()) + i);
				int color = fixed.nextInt(4) == 0 ? 0xC9B4FF : 0xFFFFFF;
				sprite(dot, x, y, size, size, Painter.alpha(color, space * (0.35 + 0.6 * Math.max(0, shine))));
			}
			glow(w * 0.62, h * 0.30, 900 * s, 0x7B3FD6, 0.35 * space);
			glow(w * 0.30, h * 0.20, 700 * s, 0x3F5BD6, 0.28 * space);
			double size = 430 * s;
			glow(w * 0.415 - lookX * 4 * s, h * 0.24 - lookY * 3 * s, size * 1.5, 0xC79BFF, 0.22 * space);
			p.image("planet", w * 0.415 - size / 2 - lookX * 4 * s, h * 0.24 - size / 2 - lookY * 3 * s, size, size, 0, 0, 1, 1, Painter.alpha(0xFFFFFF, space));
		}
		double sunX = w * 0.40 - lookX * 3 * s;
		double sunY = h * 0.13 - lookY * 2 * s;
		int sun = tone(before.sun, scene.sun);
		double power = blend(before.sunPower, scene.sunPower);
		glow(sunX, sunY, 1250 * s, sun, 0.42 * power);
		glow(sunX, sunY, 460 * s, sun, 0.62 * power);
		double disc = (1 - space) * (1 - presence(Scene.UNDERWATER));
		if (disc > 0) {
			// a square sun, as it should be in a block world
			double size = 86 * s;
			p.round(sunX - size / 2, sunY - size / 2, size, size, 6 * s, Painter.alpha(Painter.mix(sun, 0xFFFFFF, 0.55), 0.92 * disc * Math.min(1, power)));
		}
		double clouds = blend(before.cloudPower, scene.cloudPower);
		if (clouds > 0.01) {
			int tint = tone(before.cloudPower > 0 ? before.cloud : scene.cloud, scene.cloudPower > 0 ? scene.cloud : before.cloud);
			for (int i = 0; i < 7; i++) {
				double size = (430 + 90 * (i * 7 % 5)) * s;
				double span = w + size * 2;
				double x = (i * 0.29 * span + time * (5 + i % 3 * 2.5) * s) % span - size - lookX * 4 * s;
				double y = h * (0.035 + 0.055 * (i * 3 % 7)) - lookY * 2 * s;
				float u = i % 2 * 0.5F;
				float v = i / 2 % 2 * 0.5156F;
				p.image("clouds", x, y, size, size * 330 / 768, u, v, u + 0.5F, v + 0.484F, Painter.alpha(tint, clouds * (0.95 - 0.10 * (i % 3))));
			}
		}
		double water = presence(Scene.UNDERWATER);
		if (water > 0) {
			for (int i = 0; i < 9; i++) {
				double x = w * (0.10 + i * 0.11) + Math.sin(time * 0.25 + i * 1.7) * 50 * s;
				double wide = (50 + 45 * (i * 5 % 4)) * s;
				double lean = (i - 4) * 55 * s;
				double a = water * (0.11 + 0.08 * Math.sin(time * 0.6 + i * 2.1));
				int on = Painter.alpha(0xF2FFFF, a * 1.7);
				int off = 0x00F2FFFF;
				float u = Sheet.whiteU;
				float v = Sheet.whiteV;
				double y = h * 0.86;
				p.quad(Sheet.UI, x - wide * 0.2, -4, u, v, on & 0xFFFFFF, x + lean - wide, y, u, v, off, x + lean, y, u, v, off, x, -4, u, v, on);
				p.quad(Sheet.UI, x, -4, u, v, on, x + lean, y, u, v, off, x + lean + wide, y, u, v, off, x + wide * 0.2, -4, u, v, on & 0xFFFFFF);
			}
		}
	}

	private void mist(double ph, double py) {
		int color = tone(before.horizon, scene.horizon);
		double y = py + ph * 0.50;
		p.gradient(0, y, w, ph * 0.30, Painter.alpha(color, 0), Painter.alpha(color, 0.42), Painter.alpha(color, 0.42), Painter.alpha(color, 0));
		p.gradient(0, y + ph * 0.30, w, h, Painter.alpha(color, 0.42), Painter.alpha(color, 0.42), Painter.alpha(color, 0.42), Painter.alpha(color, 0.42));
	}

	private void glow(double x, double y, double size, int color, double a) {
		sprite(Sheet.sprite("glow"), x, y, size, size, Painter.alpha(color, a));
	}

	private void sprite(Sheet.Sprite sprite, double x, double y, double sw, double sh, int color) {
		p.image(Sheet.UI, x - sw / 2, y - sh / 2, sw, sh, sprite.u0(), sprite.v0(), sprite.u1(), sprite.v1(), color);
	}

	/** How far the new scene has come at a point: below 0 not yet, above 1 completely. */
	private double reach(double x, double y, double cx, double cy) {
		double far = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy));
		double wobble = 0.055 * Math.sin(x / w * 23 + 1.3 * Math.sin(y / h * 17)) + 0.045 * Math.sin(y / h * 31 + x / w * 13) + 0.02 * Math.sin(x / w * 71 + y / h * 59);
		double d = Math.hypot(x - cx, (y - cy) * 1.15) / far + wobble;
		double edge = change * change * (3 - 2 * change) * 1.45 - 0.14;
		return (edge - d) / 0.13;
	}

	private void plate(boolean hill, double x, double y, double pw, double ph, double cx, double cy) {
		String now = hill ? scene.hill() : scene.far();
		if (change >= 1) {
			p.image(now, x, y, pw, ph, 0, 0, 1, 1, 0xFFFFFFFF);
			return;
		}
		String old = hill ? before.hill() : before.far();
		int nx = 72;
		int ny = 40;
		double[][] a = new double[ny + 1][nx + 1];
		for (int j = 0; j <= ny; j++) for (int i = 0; i <= nx; i++) a[j][i] = clamp(reach(x + pw * i / nx, y + ph * j / ny, cx, cy), 0, 1);
		for (int pass = 0; pass < 2; pass++) {
			for (int j = 0; j < ny; j++) {
				for (int i = 0; i < nx; i++) {
					double x0 = x + pw * i / nx;
					double y0 = y + ph * j / ny;
					double x1 = x + pw * (i + 1) / nx;
					double y1 = y + ph * (j + 1) / ny;
					float u0 = (float) i / nx;
					float v0 = (float) j / ny;
					float u1 = (float) (i + 1) / nx;
					float v1 = (float) (j + 1) / ny;
					p.quad(pass == 0 ? old : now, x0, y0, u0, v0, part(a[j][i], pass), x0, y1, u0, v1, part(a[j + 1][i], pass),
							x1, y1, u1, v1, part(a[j + 1][i + 1], pass), x1, y0, u1, v0, part(a[j][i + 1], pass));
				}
			}
		}
	}

	private static int part(double a, int pass) {
		return Painter.alpha(0xFFFFFF, Math.min(1, 2 * (pass == 0 ? 1 - a : a)));
	}

	/** The shining edge that runs over the hill while the scene changes. */
	private void front(double cx, double cy) {
		int color = Painter.mix(scene.sun, 0xFFFFFF, 0.5);
		int nx = 80;
		int ny = 45;
		int[][] c = new int[ny + 1][nx + 1];
		for (int j = 0; j <= ny; j++) {
			for (int i = 0; i <= nx; i++) {
				double r = reach(w * i / nx, h * j / ny, cx, cy) - 0.5;
				c[j][i] = Painter.alpha(color, 0.62 * Math.exp(-r * r * 5) * (1 - change * 0.6));
			}
		}
		float u = Sheet.whiteU;
		float v = Sheet.whiteV;
		for (int j = 0; j < ny; j++) {
			for (int i = 0; i < nx; i++) {
				p.quad(Sheet.UI, w * i / nx, h * j / ny, u, v, c[j][i], w * i / nx, h * (j + 1) / ny, u, v, c[j + 1][i],
						w * (i + 1) / nx, h * (j + 1) / ny, u, v, c[j + 1][i + 1], w * (i + 1) / nx, h * j / ny, u, v, c[j][i + 1]);
			}
		}
	}

	// ------------------------------------------------------------------ snow, leaves, bubbles

	private int wanted(Scene.Weather kind) {
		return switch (kind) {
			case SNOW -> 170;
			case PETALS -> 60;
			case POLLEN -> 55;
			case LEAVES -> 50;
			case STARS -> 45;
			case BUBBLES -> 60;
			case EMBERS -> 110;
		};
	}

	private Flake flake(boolean anywhere) {
		Flake f = new Flake();
		f.kind = scene.weather;
		f.x = random.nextDouble() * 1.2 - 0.1;
		f.z = 0.45 + random.nextDouble();
		f.phase = random.nextDouble() * 6.28;
		f.angle = random.nextDouble() * 6.28;
		boolean up = f.kind == Scene.Weather.BUBBLES || f.kind == Scene.Weather.EMBERS;
		boolean floats = f.kind == Scene.Weather.POLLEN || f.kind == Scene.Weather.STARS;
		f.y = anywhere || floats ? random.nextDouble() : up ? 1.05 : -0.05;
		switch (f.kind) {
			case SNOW -> { f.vx = 0.016; f.vy = 0.055 + 0.03 * random.nextDouble(); f.color = 0xFFFFFF; }
			case PETALS -> { f.vx = 0.035; f.vy = 0.045 + 0.02 * random.nextDouble(); f.spin = 1.4; f.color = new int[] {0xFFB3D4, 0xFFD3E6, 0xFF97C4}[random.nextInt(3)]; }
			case LEAVES -> { f.vx = 0.045; f.vy = 0.060 + 0.03 * random.nextDouble(); f.spin = 1.8; f.color = new int[] {0xF08A2E, 0xDE5A24, 0xF7BD42, 0xB8431F}[random.nextInt(4)]; }
			case POLLEN -> { f.vx = 0.010; f.vy = -0.008; f.color = 0xFFF3B0; }
			case STARS -> { f.vx = -0.006; f.vy = -0.004; f.color = random.nextBoolean() ? 0xD9C8FF : 0xA98CFF; }
			case BUBBLES -> { f.vx = 0; f.vy = -0.05 - 0.05 * random.nextDouble(); f.color = 0xE8FCFF; }
			case EMBERS -> { f.vx = 0.02; f.vy = -0.06 - 0.09 * random.nextDouble(); f.color = random.nextInt(3) == 0 ? 0xFFD27A : 0xFF7A2E; }
		}
		return f;
	}

	/** Far particles move and are drawn behind the character, near ones in front of him. */
	private void weather(double dt, boolean near) {
		if (!near) {
			boolean first = flakes.isEmpty();
			int count = 0;
			for (Flake f : flakes) if (f.kind == scene.weather) count++;
			for (int i = count; i < wanted(scene.weather); i++) {
				Flake f = flake(true);
				if (first) f.age = 1;
				flakes.add(f);
			}
			for (int i = flakes.size() - 1; i >= 0; i--) {
				Flake f = flakes.get(i);
				f.age += dt;
				if (f.kind != scene.weather) f.fade -= dt * 1.6;
				f.x += (f.vx + 0.010 * Math.sin(time * 1.1 + f.phase)) * dt * (0.6 + f.z * 0.6);
				f.y += f.vy * dt * (0.6 + f.z * 0.6);
				f.angle += f.spin * dt;
				if (f.fade <= 0) flakes.remove(i);
				else if (f.y > 1.07 || f.y < -0.07 || f.x > 1.12 || f.x < -0.12) {
					if (f.kind == scene.weather) flakes.set(i, flake(false));
					else flakes.remove(i);
				}
			}
		}
		Solid solid = new Solid(p);
		for (Flake f : flakes) {
			if (f.z > 1.0 != near) continue;
			double x = (f.x - lookX * 0.012 * f.z) * w;
			double y = (f.y - lookY * 0.008 * f.z) * h;
			double a = Math.min(1, f.age * 1.4) * Math.max(0, f.fade);
			switch (f.kind) {
				case SNOW -> sprite(Sheet.sprite("dot"), x, y, 11 * f.z * s, 11 * f.z * s, Painter.alpha(f.color, a * 0.85));
				case POLLEN, STARS -> {
					double shine = 0.35 + 0.65 * Math.pow(Math.sin(time * 0.9 + f.phase), 2);
					glow(x, y, 34 * f.z * s, f.color, a * 0.55 * shine);
					sprite(Sheet.sprite("dot"), x, y, 7 * f.z * s, 7 * f.z * s, Painter.alpha(0xFFFFFF, a * shine));
				}
				case BUBBLES -> {
					double size = (10 + 22 * Math.pow(Math.abs(Math.sin(f.phase)), 3)) * f.z * s;
					sprite(Sheet.sprite("bubble"), x + Math.sin(time * 2 + f.phase) * 7 * s, y, size, size, Painter.alpha(f.color, a * 0.75));
				}
				case EMBERS -> {
					double shine = 0.6 + 0.4 * Math.sin(time * 7 + f.phase);
					glow(x, y, 30 * f.z * s, f.color, a * 0.5 * shine);
					sprite(Sheet.sprite("dot"), x, y, 6 * f.z * s, 6 * f.z * s, Painter.alpha(Painter.mix(f.color, 0xFFFFFF, 0.35), a * shine));
				}
				default -> {
					solid.x = x + Math.sin(time * 1.3 + f.phase) * 16 * s;
					solid.y = y;
					solid.scale = (f.kind == Scene.Weather.LEAVES ? 1.75 : 1.2) * f.z * s;
					solid.tint = f.color;
					solid.alpha = a;
					double[] m = Solid.mul(Solid.rotZ(f.angle * 0.7), Solid.mul(Solid.rotX(f.angle + f.phase), Solid.rotY(f.angle * 0.6)));
					solid.leaf(Sheet.item(f.kind == Scene.Weather.LEAVES ? "leaf" : "petal"), m);
				}
			}
		}
	}

	// ------------------------------------------------------------------ the player and the things around him

	private void character(double feetX, double feetY, double ph, double mx, double my, double dt) {
		double unit = UNIT * ph;
		double tall = unit * 32;
		int light = tone(before.light, scene.light);
		floating(feetX, feetY, tall, light, mx, my, dt, true);

		double jump = 0;
		if (waveLeft > 0 && waveLeft < 0.9) jump = Math.max(0, Math.sin(waveLeft / 0.45 * Math.PI)) * 2.6;
		double k = 1 - jump * 0.06;
		sprite(Sheet.sprite("glow"), feetX + unit * 1.5, feetY + unit * 0.2, unit * 34 * k, unit * 9 * k, Painter.alpha(0x05030C, 0.85 * k));

		Solid solid = new Solid(p);
		solid.x = feetX;
		solid.y = feetY;
		solid.scale = unit;
		solid.tint = light;
		solid.eye = 200;
		double headX = feetX;
		double headY = feetY - unit * 28;
		double yaw = Math.atan((mx - headX) / (tall * 1.15));
		double pitch = Math.atan((my - headY) / (tall * 1.35));
		followYaw += (yaw - followYaw) * (1 - Math.exp(-dt * 9));
		followPitch += (pitch - followPitch) * (1 - Math.exp(-dt * 9));
		double body = clamp(followYaw * 0.42, -0.55, 0.55);
		double wave = waveLeft <= 0 || waveLeft > waveTotal ? 0 : smooth(Math.min(waveTotal - waveLeft, waveLeft) / 0.28);
		solid.player(host.slimSkin(), body, clamp(followYaw - body, -0.95, 0.95), clamp(followPitch, -0.75, 0.62), time, wave, jump);
		zones.add(new Zone("player", feetX - unit * 9, feetY - unit * 33, unit * 18, unit * 33, () -> {
			waveTotal = 2.2;
			waveLeft = 2.2;
		}));
		floating(feetX, feetY, tall, light, mx, my, dt, false);
	}

	private double followYaw;
	private double followPitch;

	private void floating(double feetX, double feetY, double tall, int light, double mx, double my, double dt, boolean behind) {
		for (int i = 0; i < FLOATING.length; i++) {
			Floating f = FLOATING[i];
			if (f.behind != behind) continue;
			double appear = ease((open - 0.25 - i * 0.08) / 0.8);
			double near = behind ? 0.85 : 1.25;
			double x = feetX + f.x * tall - lookX * 12 * near * s + push[i * 2];
			double y = feetY - f.y * tall - lookY * 7 * near * s + push[i * 2 + 1] + Math.sin(time * 1.1 + i * 1.9) * tall * 0.028 + (1 - appear) * 60 * s;
			double dx = x - mx;
			double dy = y - my;
			double d = Math.max(1, Math.hypot(dx, dy));
			double force = Math.max(0, 1 - d / (tall * 0.32)) * tall * 0.16;
			double back = 1 - Math.exp(-dt * 5);
			push[i * 2] += (dx / d * force - push[i * 2]) * back;
			push[i * 2 + 1] += (dy / d * force - push[i * 2 + 1]) * back;
			double size = tall * 0.245 * f.size;
			glow(x, y, size * 2.2, 0x8F78FF, 0.25 * appear);
			Solid solid = new Solid(p);
			solid.x = x;
			solid.y = y;
			solid.scale = size / 16;
			solid.tint = light;
			solid.eye = 120;
			solid.alpha = appear;
			double[] m = Solid.mul(Solid.rotX(0.24 + 0.10 * Math.sin(time * 0.8 + i)), Solid.mul(Solid.rotY(time * f.speed + i * 1.3), Solid.rotZ(0.12 * Math.sin(time * 0.9 + i * 2))));
			solid.item(Sheet.item(f.item), m, 1.6);
		}
	}

	// ------------------------------------------------------------------ buttons

	private double hoverOf(String id) {
		return hover.getOrDefault(id, 0.0);
	}

	private String say(String russian, String english) {
		return ru ? russian : english;
	}

	private void column(double mx, double my, Map<String, Boolean> hot) {
		List<MainButton> list = buttons();
		double bw = 316 * s;
		double bh = 58 * s;
		double gap = 12 * s;
		double left = 72 * s;
		double logo = 128 * s;
		double total = logo + list.size() * (bh + gap) - gap;
		double y = Math.max(96 * s, (h - total) / 2 - 12 * s);

		double in = ease((open - 0.10) / 0.7);
		double lx = left - (1 - in) * 40 * s;
		glow(lx + 34 * s, y + 34 * s, 230 * s, VIOLET, 0.55 * in);
		p.icon("crown", lx + 35 * s, y + 33 * s, 70 * s, Painter.alpha(0xFFFFFF, in));
		p.text("Exclusive", lx + 88 * s, y + 51 * s, 55 * s, 800, Painter.alpha(0xFFFFFF, in));
		y += logo;

		for (int i = 0; i < list.size(); i++) {
			MainButton b = list.get(i);
			String id = "main" + i;
			double a = ease((open - 0.20 - i * 0.06) / 0.6);
			double t = hoverOf(id);
			double x = left - (1 - a) * 50 * s + t * 9 * s;
			Zone zone = new Zone(id, x, y, bw, bh, () -> host.run(b.action));
			zones.add(zone);
			boolean over = zone.contains(mx, my);
			if (over) focus = -1;
			boolean on = over || focus == i;
			hot.put(id, on);
			if (t > 0.01) glow(x + bw / 2, y + bh / 2, bw * 1.25, VIOLET, 0.35 * t);
			p.round(x, y, bw, bh, bh / 2, Painter.alpha(Painter.mix(PANEL, VIOLET, t), (0.62 + 0.36 * t) * a));
			p.outline(x, y, bw, bh, bh / 2, 1.3 * s, Painter.alpha(0xFFFFFF, (0.13 + 0.17 * t) * a));
			double disc = bh - 14 * s;
			p.round(x + 7 * s, y + 7 * s, disc, disc, disc / 2, Painter.alpha(Painter.mix(0xFFFFFF, 0xFFFFFF, t), (0.09 + 0.10 * t) * a));
			p.icon(b.icon, x + 7 * s + disc / 2, y + bh / 2, 23 * s, Painter.alpha(0xFFFFFF, a));
			p.text(say(b.ru, b.en), x + 68 * s, y + bh / 2 + 7 * s, 20 * s, 600, Painter.alpha(0xFFFFFF, a));
			if (t > 0.02) p.icon("arrow", x + bw - 28 * s - (1 - t) * 10 * s, y + bh / 2, 19 * s, Painter.alpha(0xFFFFFF, t * a));
			y += bh + gap;
		}
	}

	private void pill(double x, double y, double pw, double ph, double a) {
		p.round(x, y, pw, ph, ph / 2, Painter.alpha(PANEL, 0.62 * a));
		p.outline(x, y, pw, ph, ph / 2, 1.3 * s, Painter.alpha(0xFFFFFF, 0.13 * a));
	}

	private void header(double mx, double my, Map<String, Boolean> hot) {
		double a = ease((open - 0.15) / 0.7);
		double y = 28 * s - (1 - a) * 26 * s;
		double ph = 52 * s;
		String name = host.playerName();
		double nw = Painter.width(name, 18 * s, 600);
		double x = 72 * s;
		pill(x, y, 62 * s + nw + 24 * s, ph, a);
		double head = 34 * s;
		int white = Painter.alpha(0xFFFFFF, a);
		p.image(Solid.SKIN, x + 14 * s, y + (ph - head) / 2, head, head, 8.01F / 64, 8.01F / 64, 15.99F / 64, 15.99F / 64, white);
		p.image(Solid.SKIN, x + 13 * s, y + (ph - head) / 2 - s, head + 2 * s, head + 2 * s, 40.01F / 64, 8.01F / 64, 47.99F / 64, 15.99F / 64, white);
		p.text(name, x + 62 * s, y + ph / 2 + 6.5 * s, 18 * s, 600, white);

		Host.Action[] actions = {Host.Action.CLASSIC, Host.Action.ACCESSIBILITY, Host.Action.LANGUAGE, Host.Action.SKIN};
		String[] icons = {"classic", "access", "globe", "skin"};
		String[] names = {say("Обычное меню", "Vanilla menu"), say("Специальные возможности", "Accessibility"), say("Язык", "Language"), say("Внешний вид", "Skin customization")};
		double bx = w - 72 * s - ph;
		for (int i = 0; i < actions.length; i++) {
			String id = "top" + i;
			double t = hoverOf(id);
			Host.Action action = actions[i];
			Zone zone = new Zone(id, bx, y, ph, ph, () -> host.run(action));
			zones.add(zone);
			hot.put(id, zone.contains(mx, my));
			p.round(bx, y, ph, ph, ph / 2, Painter.alpha(Painter.mix(PANEL, VIOLET, t), (0.62 + 0.36 * t) * a));
			p.outline(bx, y, ph, ph, ph / 2, 1.3 * s, Painter.alpha(0xFFFFFF, 0.13 * a));
			p.icon(icons[i], bx + ph / 2, y + ph / 2, 23 * s, white);
			if (t > 0.02) {
				double tw = Painter.width(names[i], 15 * s, 600) + 26 * s;
				double tx = Math.min(bx + ph / 2 - tw / 2, w - 24 * s - tw);
				double ty = y + ph + 10 * s - (1 - t) * 6 * s;
				p.round(tx, ty, tw, 34 * s, 10 * s, Painter.alpha(PANEL, 0.92 * t));
				p.text(names[i], tx + 13 * s, ty + 22.5 * s, 15 * s, 600, Painter.alpha(0xFFFFFF, t));
			}
			bx -= ph + 10 * s;
		}
	}

	private void footer(double mx, double my, Map<String, Boolean> hot) {
		double a = ease((open - 0.35) / 0.7);
		double bottom = h - 28 * s + (1 - a) * 30 * s;
		double ph = 54 * s;
		int[] now = host.clock();
		String clock = String.format("%02d:%02d", now[0], now[1]);
		String date = ru ? now[2] + " " + MONTHS[now[3] - 1] : now[2] + " " + MONTHS_EN[now[3] - 1];
		double cw = 62 * s + Painter.width(clock, 18 * s, 600) + 12 * s + Painter.width(date, 15 * s, 600);
		double cx = w - 72 * s - cw;
		pill(cx, bottom - ph, cw, ph, a);
		p.icon("clock", cx + 30 * s, bottom - ph / 2, 22 * s, Painter.alpha(0xB9A9FF, a));
		double after = p.text(clock, cx + 50 * s, bottom - ph / 2 + 6.5 * s, 18 * s, 600, Painter.alpha(0xFFFFFF, a));
		p.text(date, cx + 60 * s + after, bottom - ph / 2 + 5.5 * s, 15 * s, 600, Painter.alpha(0xFFFFFF, 0.66 * a));

		String version = host.version();
		double vw = Painter.width(version, 15 * s, 600);
		p.text(version, 72 * s, bottom - 28 * s, 15 * s, 600, Painter.alpha(0xFFFFFF, 0.78 * a));
		p.text("© Mojang AB", 72 * s, bottom - 9 * s, 13 * s, 600, Painter.alpha(0xFFFFFF, 0.50 * a));

		// the switch of the scenes: all names when there is room, otherwise only the chosen one
		Scene[] all = Scene.values();
		double free = 2 * Math.min(w / 2 - 72 * s - vw - 26 * s, cx - 26 * s - w / 2);
		boolean names = barWidth(all, true) <= free;
		double size = barWidth(all, names);
		double x = w / 2 - size / 2;
		double y = bottom - ph;
		pill(x, y, size, ph, a);
		x += 7 * s;
		for (Scene item : all) {
			if (item == Scene.SPACE) {
				p.gradient(x + 6 * s, y + 17 * s, 1.5 * s, ph - 34 * s, Painter.alpha(0xFFFFFF, 0.2 * a), Painter.alpha(0xFFFFFF, 0.2 * a), Painter.alpha(0xFFFFFF, 0.2 * a), Painter.alpha(0xFFFFFF, 0.2 * a));
				x += 14 * s;
			}
			boolean chosen = item == scene;
			double iw = tabWidth(item, names || chosen);
			String id = "scene" + item.ordinal();
			Zone zone = new Zone(id, x, y + 7 * s, iw, ph - 14 * s, () -> select(item));
			zones.add(zone);
			boolean over = zone.contains(mx, my);
			hot.put(id, over);
			double t = hoverOf(id);
			double ih = ph - 14 * s;
			if (chosen) p.round(x, y + 7 * s, iw, ih, ih / 2, Painter.alpha(VIOLET, a));
			else if (t > 0.01) p.round(x, y + 7 * s, iw, ih, ih / 2, Painter.alpha(0xFFFFFF, 0.13 * t * a));
			double shown = (chosen ? 1 : 0.72 + 0.28 * t) * a;
			p.icon(item.id, x + 23 * s, y + ph / 2, 20 * s, Painter.alpha(0xFFFFFF, shown));
			if (names || chosen) p.text(say(item.ru, item.en), x + 40 * s, y + ph / 2 + 5.5 * s, 15 * s, 600, Painter.alpha(0xFFFFFF, shown));
			if (t > 0.02 && !chosen) preview(item, x + iw / 2, y - 14 * s, t);
			if (over && t > 0.5) {
				host.prepare(item.far());
				host.prepare(item.hill());
			}
			x += iw;
		}
	}

	private double tabWidth(Scene item, boolean name) {
		return name ? 56 * s + Painter.width(say(item.ru, item.en), 15 * s, 600) : 46 * s;
	}

	private double barWidth(Scene[] all, boolean names) {
		double sum = 28 * s;
		for (Scene item : all) sum += tabWidth(item, names || item == scene);
		return sum;
	}

	/** A small picture of the scene above the switch. */
	private void preview(Scene item, double cx, double bottom, double t) {
		double pw = 232 * s;
		double ph = pw * 9 / 16;
		double x = clamp(cx - pw / 2, 24 * s, w - 24 * s - pw);
		double y = bottom - ph + (1 - t) * 12 * s;
		p.round(x - 5 * s, y - 5 * s, pw + 10 * s, ph + 10 * s, 12 * s, Painter.alpha(PANEL, 0.92 * t));
		int i = item.ordinal();
		float u = i % 4 / 4F;
		float v = i / 4 / 2F;
		p.image("thumbs", x, y, pw, ph, u + 0.001F, v + 0.002F, u + 0.249F, v + 0.498F, Painter.alpha(0xFFFFFF, t));
		p.outline(x - 1.5 * s, y - 1.5 * s, pw + 3 * s, ph + 3 * s, 8 * s, 4 * s, Painter.alpha(PANEL, t));
	}
}
