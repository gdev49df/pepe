package dev.gdev.exclusivemenu.forge;

import dev.gdev.exclusivemenu.Platform;
import net.minecraftforge.api.distmarker.Dist;
import net.minecraftforge.client.gui.ModListScreen;
import net.minecraftforge.fml.common.Mod;
import net.minecraftforge.fml.loading.FMLEnvironment;

@Mod("exclusivemenu")
public final class ForgeEntry {
	public ForgeEntry() {
		if (FMLEnvironment.dist == Dist.CLIENT) Client.start();
	}

	/** Apart, so that a server never loads the screens. */
	private static final class Client {
		static void start() {
			Platform.loader = "Forge";
			Platform.modList = ModListScreen::new;
		}
	}
}
