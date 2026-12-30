package dev.gdev.exclusivemenu;

import com.mojang.blaze3d.platform.NativeImage;
import com.mojang.blaze3d.systems.RenderSystem;
import com.mojang.blaze3d.textures.AddressMode;
import com.mojang.blaze3d.textures.FilterMode;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import net.minecraft.client.renderer.texture.DynamicTexture;

/**
 * A picture of the menu, read straight from the jar. The resource manager of the game does not see
 * the files of a mod on Fabric without Fabric API, so it is not used here.
 */
final class MenuTexture extends DynamicTexture {
	private MenuTexture(String path, NativeImage image, boolean smooth) {
		super(() -> path, image);
		AddressMode address = smooth ? AddressMode.CLAMP_TO_EDGE : AddressMode.REPEAT;
		FilterMode filter = smooth ? FilterMode.LINEAR : FilterMode.NEAREST;
		this.sampler = RenderSystem.getSamplerCache().getSampler(address, address, filter, filter, false);
	}

	/** A picture with a .mcmeta file beside it is smoothed, the pixel art is not. */
	static MenuTexture load(String name) {
		String path = "/assets/exclusivemenu/textures/menu/" + name + ".png";
		try (InputStream in = MenuTexture.class.getResourceAsStream(path)) {
			if (in == null) throw new IOException("Not in the jar: " + path);
			boolean smooth = MenuTexture.class.getResource(path + ".mcmeta") != null;
			return new MenuTexture(path, NativeImage.read(in), smooth);
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
	}
}
