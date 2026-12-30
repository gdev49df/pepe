package dev.gdev.exclusivemenu.core;

/** The seven places. Colours are 0xRRGGBB. */
public enum Scene {
	WINTER("winter", "Зима", "Winter", 0x4F86C9, 0x9CC4EE, 0xDCEBFB, 0xFFF4DC, 0.75, 0xFFFFFF, 0.95, 0xF3F6FF, Weather.SNOW),
	SPRING("spring", "Весна", "Spring", 0x4C95E0, 0x9CCBF5, 0xFBE3EE, 0xFFF3D0, 0.85, 0xFFFFFF, 0.95, 0xFFF6F2, Weather.PETALS),
	SUMMER("summer", "Лето", "Summer", 0x2C80DE, 0x73B8F4, 0xD4EEFC, 0xFFF6C8, 1.0, 0xFFFFFF, 1.0, 0xFFF9EA, Weather.POLLEN),
	AUTUMN("autumn", "Осень", "Autumn", 0x6C7FB8, 0xF0B98C, 0xFFDDA8, 0xFFD27A, 1.0, 0xFFE9D6, 0.95, 0xFFE9CC, Weather.LEAVES),
	SPACE("space", "Космос", "Space", 0x07051A, 0x1A1148, 0x4B2A8C, 0xB79BFF, 0.35, 0x000000, 0.0, 0xCFC4FF, Weather.STARS),
	UNDERWATER("underwater", "Под водой", "Underwater", 0x5AD0EE, 0x2A9FCB, 0x1B7FAE, 0xE6FFFF, 0.9, 0x000000, 0.0, 0xB8EAF6, Weather.BUBBLES),
	VOLCANO("volcano", "Вулкан", "Volcano", 0x1C0F1A, 0x571F1E, 0xD0502A, 0xFF7A30, 0.8, 0x5A3A3C, 0.85, 0xFFCDB0, Weather.EMBERS);

	enum Weather { SNOW, PETALS, POLLEN, LEAVES, STARS, BUBBLES, EMBERS }

	final String id;
	final String ru;
	final String en;
	final int top;
	final int middle;
	final int horizon;
	final int sun;
	final double sunPower;
	final int cloud;
	final double cloudPower;
	final int light;
	final Weather weather;

	Scene(String id, String ru, String en, int top, int middle, int horizon, int sun, double sunPower, int cloud, double cloudPower, int light, Weather weather) {
		this.id = id;
		this.ru = ru;
		this.en = en;
		this.top = top;
		this.middle = middle;
		this.horizon = horizon;
		this.sun = sun;
		this.sunPower = sunPower;
		this.cloud = cloud;
		this.cloudPower = cloudPower;
		this.light = light;
		this.weather = weather;
	}

	public String id() {
		return id;
	}

	public String far() {
		return id + "_far";
	}

	public String hill() {
		return id + "_hill";
	}

	/** The season on the calendar (northern half of the world), month from 1 to 12. */
	public static Scene ofMonth(int month) {
		return month == 12 || month < 3 ? WINTER : month < 6 ? SPRING : month < 9 ? SUMMER : AUTUMN;
	}

	public static Scene byId(String id, Scene fallback) {
		for (Scene scene : values()) if (scene.id.equals(id)) return scene;
		return fallback;
	}
}
