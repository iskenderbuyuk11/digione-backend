import test from "node:test";
import assert from "node:assert/strict";
import {
  sponsorWidgetConfig,
  widgetConfigFor,
  contentSchemaFor,
} from "../src/streamer-core.js";
import {
  sponsorConfig,
  sponsorTiming,
} from "../../frontend/streamer/assets/sponsor-config.js";

test("Sponsor: browser and API agree on transparent, silent 600×180 defaults", () => {
  const api = sponsorWidgetConfig.parse({});
  const browser = sponsorConfig();
  assert.deepEqual(api, browser);
  assert.equal(api.width, 600);
  assert.equal(api.height, 180);
  assert.equal(api.opacity, 0);
  assert.equal(api.sound, false);
  assert.equal(api.sponsor.imageDuration, 2);
  assert.equal(api.sponsor.textDuration, 3);
});
test("Sponsor: unsafe, non-finite, out-of-range and unknown settings are rejected", () => {
  for (const sponsor of [
    { imageSize: 10000 },
    { textSize: 0 },
    { imageDuration: -1 },
    { textDuration: Infinity },
    { lightIntensity: 2 },
    { imageUrl: "https://untrusted.example/logo.svg" },
  ])
    assert.equal(sponsorWidgetConfig.safeParse({ sponsor }).success, false);
  assert.equal(sponsorWidgetConfig.safeParse({ sound: true }).success, false);
  assert.equal(
    sponsorWidgetConfig.safeParse({ theme: "rainbow" }).success,
    false,
  );
  const custom = sponsorWidgetConfig.parse({
    theme: "light",
    speed: 1.5,
    opacity: 0.25,
    sponsor: {
      imageSize: 140,
      textSize: 78,
      imageDuration: 2.5,
      textDuration: 4,
      lightIntensity: 0.7,
    },
  });
  assert.deepEqual(sponsorConfig(custom), custom);
  assert.equal(
    contentSchemaFor("sponsor").safeParse({ defaults: custom }).success,
    true,
  );
});
test("Sponsor: legacy widget configuration and defaults stay unchanged", () => {
  const legacy = widgetConfigFor("banner").parse({});
  assert.equal(legacy.width, 800);
  assert.equal(legacy.height, 200);
  assert.equal(legacy.opacity, 0.85);
  assert.equal("sponsor" in legacy, false);
  assert.equal(
    widgetConfigFor("banner").safeParse({ sponsor: { textSize: 80 } }).success,
    false,
  );
});
test("Sponsor: cycle reserves both image holds, text holds and complete flip transitions", () => {
  for (const settings of [
    { imageDuration: 2, textDuration: 3 },
    { imageDuration: 0.5, textDuration: 0.5 },
    { imageDuration: 30, textDuration: 30 },
  ]) {
    const t = sponsorTiming(sponsorConfig({ sponsor: settings }));
    assert.equal(t.hold, settings.imageDuration * 1000);
    assert.equal(t.text, settings.textDuration * 1000);
    assert.equal(t.half, t.hold + t.slide + t.text + t.hide + t.home + t.flip);
    assert.equal(t.total, t.half * 2);
    assert.ok(t.half - t.flip > t.hold + t.slide + t.text);
  }
  const fast = sponsorTiming(sponsorConfig({ speed: 2 }));
  assert.equal(fast.hold, 2000);
  assert.equal(fast.text, 3000);
  assert.equal(fast.flip, 600);
});
