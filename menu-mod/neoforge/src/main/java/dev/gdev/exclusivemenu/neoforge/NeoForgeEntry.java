package dev.gdev.exclusivemenu.neoforge;

import dev.gdev.exclusivemenu.Platform;
import net.neoforged.api.distmarker.Dist;
import net.neoforged.fml.common.Mod;
import net.neoforged.neoforge.client.gui.ModListScreen;

@Mod(value = "exclusivemenu", dist = Dist.CLIENT)
public final class NeoForgeEntry {
	public NeoForgeEntry() {
		Platform.loader = "NeoForge";
		Platform.modList = ModListScreen::new;
	}
}
