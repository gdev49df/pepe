package dev.gdev.exclusivemenu.core;

/** What the menu needs from the game. */
public interface Host {
	enum Action { SOLO, MULTI, SKIN, MODS, SETTINGS, QUIT, LANGUAGE, ACCESSIBILITY, CLASSIC }

	void run(Action action);

	void click();

	/** Loads a texture early, so that the change of the scene does not stutter. */
	void prepare(String texture);

	void saveScene(Scene scene);

	String playerName();

	/** Arms are 3 pixels wide instead of 4. */
	boolean slimSkin();

	boolean russian();

	boolean hasMods();

	String version();

	/** Hours, minutes, day of the month, month from 1 to 12. */
	int[] clock();
}
