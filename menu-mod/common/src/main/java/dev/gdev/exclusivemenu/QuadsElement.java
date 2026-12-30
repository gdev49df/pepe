package dev.gdev.exclusivemenu;

import com.mojang.blaze3d.pipeline.RenderPipeline;
import com.mojang.blaze3d.vertex.VertexConsumer;
import dev.gdev.exclusivemenu.core.Painter;
import net.minecraft.client.gui.navigation.ScreenRectangle;
import net.minecraft.client.gui.render.TextureSetup;
import net.minecraft.client.gui.render.state.GuiElementRenderState;
import net.minecraft.client.renderer.RenderPipelines;
import org.joml.Matrix3x2f;

/** Hands the quads of the menu to the interface renderer of the game. */
record QuadsElement(Painter.Batch batch, TextureSetup textureSetup, Matrix3x2f pose, ScreenRectangle bounds) implements GuiElementRenderState {
	@Override
	public void buildVertices(VertexConsumer vertices) {
		float[] d = batch.data;
		for (int i = 0; i < batch.quads * 4; i++) {
			int k = i * 4;
			vertices.addVertexWith2DPose(pose, d[k], d[k + 1]).setUv(d[k + 2], d[k + 3]).setColor(batch.colors[i]);
		}
	}

	@Override
	public RenderPipeline pipeline() {
		return RenderPipelines.GUI_TEXTURED;
	}

	@Override
	public ScreenRectangle scissorArea() {
		return null;
	}
}
