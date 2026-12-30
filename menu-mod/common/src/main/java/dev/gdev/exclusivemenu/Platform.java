package dev.gdev.exclusivemenu;

import java.util.function.UnaryOperator;
import net.minecraft.client.gui.screens.Screen;

/** Filled in by the Fabric, Forge or NeoForge entry point. */
public final class Platform {
	public static String loader = "";
	/** Makes the list of mods for a parent screen; null when the loader has no such screen. */
	public static UnaryOperator<Screen> modList;

	private Platform() {}
}
