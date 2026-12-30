package dev.gdev.exclusivemenu;

import dev.gdev.exclusivemenu.core.Host;
import dev.gdev.exclusivemenu.core.Scene;
import java.io.IOException;
import java.io.Reader;
import java.io.Writer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.function.Supplier;
import net.minecraft.SharedConstants;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.gui.screens.multiplayer.JoinMultiplayerScreen;
import net.minecraft.client.gui.screens.multiplayer.SafetyScreen;
import net.minecraft.client.gui.screens.options.AccessibilityOptionsScreen;
import net.minecraft.client.gui.screens.options.LanguageSelectScreen;
import net.minecraft.client.gui.screens.options.OptionsScreen;
import net.minecraft.client.gui.screens.options.SkinCustomizationScreen;
import net.minecraft.client.gui.screens.worldselection.SelectWorldScreen;
import net.minecraft.client.renderer.texture.AbstractTexture;
import net.minecraft.client.resources.sounds.SimpleSoundInstance;
import net.minecraft.resources.Identifier;
import net.minecraft.sounds.SoundEvents;
import net.minecraft.world.entity.player.PlayerModelType;
import net.minecraft.world.entity.player.PlayerSkin;

/** Connects the menu with the game: screens, sounds, textures, the skin and the saved scene. */
final class GameHost implements Host {
	private static final String MOD_VERSION = "1.0.1";
	private final Minecraft game = Minecraft.getInstance();
	private final Map<String, Identifier> ids = new HashMap<>();
	private final Set<String> registered = new HashSet<>();
	private final Path config = game.gameDirectory.toPath().resolve("config").resolve("exclusive-menu.properties");
	private final Supplier<PlayerSkin> skin = game.getSkinManager().createLookup(game.getGameProfile(), false);
	Screen screen;

	@Override
	public void run(Action action) {
		switch (action) {
			case SOLO -> game.setScreen(new SelectWorldScreen(screen));
			case MULTI -> game.setScreen(game.options.skipMultiplayerWarning ? new JoinMultiplayerScreen(screen) : new SafetyScreen(screen));
			case SKIN -> game.setScreen(new SkinCustomizationScreen(screen, game.options));
			case SETTINGS -> game.setScreen(new OptionsScreen(screen, game.options));
			case LANGUAGE -> game.setScreen(new LanguageSelectScreen(screen, game.options, game.getLanguageManager()));
			case ACCESSIBILITY -> game.setScreen(new AccessibilityOptionsScreen(screen, game.options));
			case CLASSIC -> ExclusiveScreen.openVanilla();
			case QUIT -> game.stop();
			case MODS -> {
				if (hasMods()) game.setScreen(Platform.modList.apply(screen));
			}
		}
	}

	@Override
	public void click() {
		game.getSoundManager().play(SimpleSoundInstance.forUI(SoundEvents.UI_BUTTON_CLICK, 1.0F));
	}

	AbstractTexture texture(String name) {
		if (name.equals("@skin")) return game.getTextureManager().getTexture(skin.get().body().texturePath());
		Identifier id = id(name);
		if (registered.add(name)) game.getTextureManager().register(id, MenuTexture.load(name));
		return game.getTextureManager().getTexture(id);
	}

	private Identifier id(String name) {
		return ids.computeIfAbsent(name, key -> Identifier.fromNamespaceAndPath("exclusivemenu", "textures/menu/" + key + ".png"));
	}

	@Override
	public void prepare(String name) {
		texture(name);
	}

	/** Big pictures of the other scenes are not kept in the video memory during the game. */
	void freeTextures(Scene keep) {
		registered.removeIf(name -> {
			boolean scenePicture = name.endsWith("_far") || name.endsWith("_hill");
			if (!scenePicture || name.equals(keep.far()) || name.equals(keep.hill())) return false;
			game.getTextureManager().release(id(name));
			return true;
		});
	}

	Scene savedScene() {
		Properties saved = new Properties();
		if (Files.exists(config)) {
			try (Reader reader = Files.newBufferedReader(config)) {
				saved.load(reader);
			} catch (IOException | IllegalArgumentException e) {
				// a damaged file only means that the season of the calendar is shown
			}
		}
		return Scene.byId(saved.getProperty("scene", ""), Scene.ofMonth(LocalDateTime.now().getMonthValue()));
	}

	@Override
	public void saveScene(Scene scene) {
		Properties saved = new Properties();
		saved.setProperty("scene", scene.id());
		try {
			Files.createDirectories(config.getParent());
			try (Writer writer = Files.newBufferedWriter(config)) {
				saved.store(writer, "Exclusive Menu");
			}
		} catch (IOException e) {
			// the scene is then only not remembered
		}
	}

	@Override
	public String playerName() {
		return game.getUser().getName();
	}

	@Override
	public boolean slimSkin() {
		return skin.get().model() == PlayerModelType.SLIM;
	}

	@Override
	public boolean russian() {
		String language = game.getLanguageManager().getSelected();
		return language.startsWith("ru") || language.startsWith("kk") || language.startsWith("be") || language.startsWith("uk") || language.startsWith("tt") || language.startsWith("ba");
	}

	@Override
	public boolean hasMods() {
		return Platform.modList != null;
	}

	@Override
	public String version() {
		return "Exclusive Menu " + MOD_VERSION + " · Minecraft " + SharedConstants.getCurrentVersion().name() + " · " + Platform.loader;
	}

	@Override
	public int[] clock() {
		LocalDateTime now = LocalDateTime.now();
		return new int[] {now.getHour(), now.getMinute(), now.getDayOfMonth(), now.getMonthValue()};
	}
}
