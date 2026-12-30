package dev.gdev.exclusivemenu.core;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Where every icon, letter and pixel item sits in the textures (read from menu.txt). */
public final class Sheet {
	public static final String UI = "ui";
	public static final String ART = "art";
	private static final float UI_W = 2048;
	private static final float UI_H = 1024;
	private static final float ART_W = 128;
	private static final float ART_H = 64;

	public record Sprite(float u0, float v0, float u1, float v1, int w, int h) {}

	public record Glyph(float u0, float v0, float u1, float v1, int w, int h, int dx, int dy, double advance) {}

	/** `rows` has one bit per pixel of the 16x16 picture. */
	public record Item(int x, int y, int[] rows) {
		boolean solid(int px, int py) {
			return px >= 0 && py >= 0 && px < 16 && py < 16 && (rows[py] >> px & 1) == 1;
		}

		float u(double px) {
			return (float) ((x + px) / ART_W);
		}

		float v(double py) {
			return (float) ((y + py) / ART_H);
		}
	}

	static final class Font {
		final int weight;
		final int size;
		final double space;
		final Map<Character, Glyph> glyphs = new HashMap<>();

		Font(int weight, int size, double space) {
			this.weight = weight;
			this.size = size;
			this.space = space;
		}
	}

	static float whiteU;
	static float whiteV;
	private static final Map<String, Sprite> SPRITES = new HashMap<>();
	private static final Map<String, Item> ITEMS = new HashMap<>();
	private static final List<Font> FONTS = new ArrayList<>();

	static {
		try (InputStream in = Sheet.class.getResourceAsStream("/assets/exclusivemenu/menu.txt");
				BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
			Font font = null;
			for (String line = reader.readLine(); line != null; line = reader.readLine()) {
				String[] p = line.split(" ");
				switch (p[0]) {
					case "S" -> {
						int x = Integer.parseInt(p[2]);
						int y = Integer.parseInt(p[3]);
						int w = Integer.parseInt(p[4]);
						int h = Integer.parseInt(p[5]);
						SPRITES.put(p[1], new Sprite(x / UI_W, y / UI_H, (x + w) / UI_W, (y + h) / UI_H, w, h));
					}
					case "F" -> {
						font = new Font(Integer.parseInt(p[1]), Integer.parseInt(p[2]), Double.parseDouble(p[4]));
						FONTS.add(font);
					}
					case "G" -> {
						int x = Integer.parseInt(p[2]);
						int y = Integer.parseInt(p[3]);
						int w = Integer.parseInt(p[4]);
						int h = Integer.parseInt(p[5]);
						font.glyphs.put((char) Integer.parseInt(p[1]), new Glyph(x / UI_W, y / UI_H, (x + w) / UI_W, (y + h) / UI_H,
								w, h, Integer.parseInt(p[6]), Integer.parseInt(p[7]), Double.parseDouble(p[8])));
					}
					case "A" -> {
						int[] rows = new int[16];
						for (int i = 0; i < 16; i++) rows[i] = Integer.parseInt(p[4].substring(i * 4, i * 4 + 4), 16);
						ITEMS.put(p[1], new Item(Integer.parseInt(p[2]), Integer.parseInt(p[3]), rows));
					}
					default -> { }
				}
			}
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
		Sprite white = SPRITES.get("white");
		whiteU = (white.u0() + white.u1()) / 2;
		whiteV = (white.v0() + white.v1()) / 2;
	}

	private Sheet() {}

	static Sprite sprite(String name) {
		return SPRITES.get(name);
	}

	static Sprite icon(String name, double size) {
		if (name.equals("crown")) return SPRITES.get(size > 70 ? "crown@192" : "crown@64");
		return SPRITES.get(name + (size > 30 ? "@56" : "@28"));
	}

	static Item item(String name) {
		return ITEMS.get(name);
	}

	/** The smallest baked size that is not blurry at the wanted size. */
	static Font font(int weight, double size) {
		Font best = null;
		for (Font f : FONTS) {
			if (f.weight != weight) continue;
			best = f;
			if (f.size >= size * 0.93) break;
		}
		return best;
	}
}
