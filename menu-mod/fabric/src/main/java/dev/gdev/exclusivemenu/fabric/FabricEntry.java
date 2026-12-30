package dev.gdev.exclusivemenu.fabric;

import dev.gdev.exclusivemenu.Platform;
import java.lang.reflect.Method;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.gui.screens.Screen;

public final class FabricEntry implements ClientModInitializer {
	@Override
	public void onInitializeClient() {
		Platform.loader = "Fabric";
		// Fabric has no list of mods of its own, Mod Menu adds one.
		if (!FabricLoader.getInstance().isModLoaded("modmenu")) return;
		try {
			Method create = Class.forName("com.terraformersmc.modmenu.api.ModMenuApi").getMethod("createModsScreen", Screen.class);
			Platform.modList = parent -> {
				try {
					return (Screen) create.invoke(null, parent);
				} catch (ReflectiveOperationException e) {
					return parent;
				}
			};
		} catch (ReflectiveOperationException e) {
			// another version of Mod Menu: the menu works without the button
		}
	}
}
