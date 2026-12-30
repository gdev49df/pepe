package dev.gdev.exclusivemenu.mixin;

import dev.gdev.exclusivemenu.ExclusiveScreen;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.multiplayer.ClientLevel;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(Minecraft.class)
abstract class MinecraftMixin {
	@Shadow
	public ClientLevel level;

	@Shadow
	public abstract void setScreen(Screen screen);

	/** Every way to the usual main menu leads to the Exclusive one. */
	@Inject(method = "setScreen", at = @At("HEAD"), cancellable = true)
	private void exclusivemenu$replace(Screen next, CallbackInfo info) {
		if (ExclusiveScreen.replaces(next, level != null)) {
			info.cancel();
			setScreen(new ExclusiveScreen());
		}
	}
}
