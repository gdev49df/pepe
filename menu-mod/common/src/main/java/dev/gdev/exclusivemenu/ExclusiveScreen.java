package dev.gdev.exclusivemenu;

import com.mojang.blaze3d.platform.Window;
import dev.gdev.exclusivemenu.core.Menu;
import dev.gdev.exclusivemenu.core.Painter;
import dev.gdev.exclusivemenu.mixin.GuiGraphicsAccessor;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.GuiGraphics;
import net.minecraft.client.gui.navigation.ScreenRectangle;
import net.minecraft.client.gui.render.TextureSetup;
import net.minecraft.client.gui.screens.TitleScreen;
import net.minecraft.client.input.KeyEvent;
import net.minecraft.client.input.MouseButtonEvent;
import net.minecraft.client.renderer.texture.AbstractTexture;
import org.joml.Matrix3x2f;
import org.lwjgl.glfw.GLFW;

/** The Exclusive main menu. It stays a TitleScreen, so that other mods recognise it. */
public final class ExclusiveScreen extends TitleScreen {
	/** Lets the usual menu of Minecraft open once. */
	private static boolean vanillaOnce;
	private static GameHost host;
	private static Menu menu;
	private long last;

	public static void openVanilla() {
		vanillaOnce = true;
		Minecraft.getInstance().setScreen(new TitleScreen());
	}

	/** True when the usual menu is about to open and has to be replaced. */
	public static boolean replaces(net.minecraft.client.gui.screens.Screen next, boolean inWorld) {
		if (next == null ? inWorld : next.getClass() != TitleScreen.class) return false;
		if (next != null && vanillaOnce) {
			vanillaOnce = false;
			return false;
		}
		return true;
	}

	private static Menu menu() {
		if (menu == null) {
			host = new GameHost();
			menu = new Menu(host, host.savedScene());
		}
		return menu;
	}

	@Override
	protected void init() {
		menu();
	}

	@Override
	public void added() {
		menu().reopen();
		last = 0;
	}

	@Override
	public void removed() {
		host.freeTextures(menu.scene());
	}

	@Override
	public void tick() {}

	@Override
	public void render(GuiGraphics graphics, int mouseX, int mouseY, float partialTick) {
		Window window = minecraft.getWindow();
		long now = System.nanoTime();
		double seconds = last == 0 ? 0 : (now - last) / 1e9;
		last = now;
		host.screen = this;
		Painter painter = new Painter();
		menu().frame(painter, window.getWidth(), window.getHeight(), mouseX(window), mouseY(window), seconds);

		float scale = 1F / window.getGuiScale();
		Matrix3x2f pose = new Matrix3x2f().scaling(scale);
		ScreenRectangle bounds = new ScreenRectangle(0, 0, graphics.guiWidth(), graphics.guiHeight());
		for (Painter.Batch batch : painter.batches()) {
			AbstractTexture texture = host.texture(batch.texture);
			TextureSetup setup = TextureSetup.singleTexture(texture.getTextureView(), texture.getSampler());
			((GuiGraphicsAccessor) graphics).exclusivemenu$state().submitGuiElement(new QuadsElement(batch, setup, pose, bounds));
		}
	}

	private double mouseX(Window window) {
		return minecraft.mouseHandler.xpos() * window.getWidth() / Math.max(1, window.getScreenWidth());
	}

	private double mouseY(Window window) {
		return minecraft.mouseHandler.ypos() * window.getHeight() / Math.max(1, window.getScreenHeight());
	}

	@Override
	public boolean mouseClicked(MouseButtonEvent event, boolean doubleClick) {
		if (event.button() != GLFW.GLFW_MOUSE_BUTTON_LEFT) return false;
		Window window = minecraft.getWindow();
		return menu().press(mouseX(window), mouseY(window));
	}

	@Override
	public boolean keyPressed(KeyEvent event) {
		switch (event.key()) {
			case GLFW.GLFW_KEY_DOWN, GLFW.GLFW_KEY_TAB -> menu().moveFocus(1);
			case GLFW.GLFW_KEY_UP -> menu().moveFocus(-1);
			case GLFW.GLFW_KEY_LEFT -> menu().moveScene(-1);
			case GLFW.GLFW_KEY_RIGHT -> menu().moveScene(1);
			case GLFW.GLFW_KEY_ENTER, GLFW.GLFW_KEY_KP_ENTER, GLFW.GLFW_KEY_SPACE -> {
				return menu().pressFocused();
			}
			default -> {
				return false;
			}
		}
		return true;
	}
}
