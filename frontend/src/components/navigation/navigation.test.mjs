import assert from "node:assert/strict";
import test from "node:test";
import { toLonLat } from "ol/proj.js";
import { authorizeMapAsset, mapFailure, routeGeometry, streetStyleUrl } from "./street-map.mjs";
import { navigationEstimate, reliableHeading } from "./navigation-session.mjs";

test("Amazon Location street assets use the light India style and keep the key on the map origin", () => {
  const origin = "https://maps.geo.ap-south-1.amazonaws.com";
  const descriptor = new URL(streetStyleUrl(origin));
  assert.equal(descriptor.pathname, "/v2/styles/Standard/descriptor");
  assert.equal(descriptor.searchParams.get("color-scheme"), "Light");
  assert.equal(descriptor.searchParams.get("political-view"), "IND");
  const tile = authorizeMapAsset("/v2/tiles/vector.basemap/15/23288/14015", origin, "test-key");
  assert.equal(tile.searchParams.get("key"), "test-key");
  assert.throws(() => authorizeMapAsset("https://elsewhere.example/v2/tiles", origin, "test-key"));
  assert.match(mapFailure(403), /map key/);
  assert.match(mapFailure(), /connection/);
});

test("every route vertex stays longitude-first through projection", () => {
  const line = [[75.8649, 25.1708], [75.873, 25.1803], [75.8534, 25.1840]];
  const projected = routeGeometry({ line }).getCoordinates().map((point) => toLonLat(point));
  assert.equal(projected.length, line.length);
  for (let index = 0; index < line.length; index += 1) {
    assert.ok(Math.abs(projected[index][0] - line[index][0]) < 1e-7);
    assert.ok(Math.abs(projected[index][1] - line[index][1]) < 1e-7);
  }
});

test("navigation summarizes remaining travel and shows heading only for reliable moving fixes", () => {
  const route = { distance: 2800, seconds: 420, estimatedAt: "2026-12-21T07:00:00.000Z" };
  const progress = { fraction: 0.5, timestamp: Date.parse("2026-12-21T07:04:00.000Z") };
  assert.deepEqual(navigationEstimate(route, progress), {
    distanceKm: "1.4", minutes: 4, arrivalTime: "2026-12-21T07:07:30.000Z",
  });
  assert.equal(reliableHeading({ heading: 89, accuracy: 6, speed: 2 }), 89);
  assert.equal(reliableHeading({ heading: 89, accuracy: 6, speed: 0 }), null);
  assert.equal(reliableHeading({ heading: 89, accuracy: 51, speed: 2 }), null);
  assert.equal(reliableHeading({ heading: null, accuracy: 6, speed: 2 }), null);
});
