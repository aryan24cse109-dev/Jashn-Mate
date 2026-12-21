import Feature from "ol/Feature.js";
import Map from "ol/Map.js";
import View from "ol/View.js";
import { defaults as defaultControls } from "ol/control/defaults.js";
import { extendCoordinate } from "ol/extent.js";
import LineString from "ol/geom/LineString.js";
import Point from "ol/geom/Point.js";
import LayerGroup from "ol/layer/Group.js";
import VectorLayer from "ol/layer/Vector.js";
import { fromLonLat } from "ol/proj.js";
import VectorSource from "ol/source/Vector.js";
import Circle from "ol/style/Circle.js";
import Fill from "ol/style/Fill.js";
import RegularShape from "ol/style/RegularShape.js";
import Stroke from "ol/style/Stroke.js";
import Style from "ol/style/Style.js";
import Text from "ol/style/Text.js";
import { unByKey } from "ol/Observable.js";
import { apply } from "ol-mapbox-style";

const region = process.env.NEXT_PUBLIC_LOCATION_REGION?.trim() || "ap-south-1";
const key = process.env.NEXT_PUBLIC_LOCATION_MAP_KEY?.trim();
const origin = /^[a-z0-9-]+$/.test(region) ? "https://maps.geo." + region + ".amazonaws.com" : null;
export const streetMapConfigured = Boolean(origin && key);

export function streetStyleUrl(mapOrigin) {
  return new URL("/v2/styles/Standard/descriptor?color-scheme=Light&political-view=IND", mapOrigin).href;
}

export function authorizeMapAsset(value, mapOrigin, apiKey) {
  const url = new URL(value, mapOrigin);
  if (url.origin !== mapOrigin || !url.pathname.startsWith("/v2/")) throw new Error("Unexpected map asset origin.");
  url.searchParams.set("key", apiKey);
  return url;
}

export function mapFailure(status) {
  if (status === 401 || status === 403) return "Amazon Location denied access to a map asset. Check the map key and allowed site referrers.";
  if (status === 429) return "Amazon Location is temporarily limiting map requests.";
  return "The street map could not load completely. Check your connection and retry.";
}

export function routeGeometry(route) {
  return new LineString(route.line.map((point) => fromLonLat(point)));
}

const routeStyle = [
  new Style({ stroke: new Stroke({ color: "#fff", width: 11, lineJoin: "round", lineCap: "round" }) }),
  new Style({ stroke: new Stroke({ color: "#0657db", width: 7, lineJoin: "round", lineCap: "round" }) }),
];

function markerStyle(label, color, radius = 7) {
  return new Style({
    image: new Circle({ radius, fill: new Fill({ color }), stroke: new Stroke({ color: "#fff", width: 2.5 }) }),
    text: new Text({ text: label, offsetY: -18, font: "600 13px sans-serif",
      fill: new Fill({ color: "#15243a" }), stroke: new Stroke({ color: "#fff", width: 4 }) }),
  });
}

export function createStreetMap(target) {
  const road = new Feature();
  road.setStyle(routeStyle);
  const pickup = new Feature();
  pickup.setStyle(markerStyle("Pickup", "#253754"));
  const destination = new Feature();
  destination.setStyle(markerStyle("Destination", "#c7212a", 8));
  const current = new Feature();
  const currentStyle = markerStyle("You", "#1764d6", 10);
  const arrow = new RegularShape({ points: 3, radius: 5, fill: new Fill({ color: "#fff" }) });
  const headingStyle = new Style({ image: arrow });
  current.setStyle(currentStyle);
  const overlays = new VectorLayer({
    source: new VectorSource({ features: [road, pickup, destination, current], wrapX: false }),
    zIndex: 100,
  });
  const view = new View({ center: [0, 0], zoom: 13, minZoom: 2, maxZoom: 20, enableRotation: false });
  const map = new Map({ target, layers: [overlays], view, controls: defaultControls({ zoom: false, rotate: false,
    attributionOptions: { collapsible: false } }) });
  let fitted = false;

  function fitRoute() {
    const size = map.getSize();
    if (!road.getGeometry() || !size?.every((dimension) => dimension > 0)) return false;
    const extent = road.getGeometry().getExtent().slice();
    extendCoordinate(extent, destination.getGeometry().getCoordinates());
    if (!fitted) extendCoordinate(extent, pickup.getGeometry().getCoordinates());
    const padding = Math.min(72, Math.floor(Math.min(...size) / 5));
    view.fit(extent, { size, padding: [padding, padding, padding, padding], maxZoom: 17 });
    fitted = true;
    return true;
  }

  const sizeListener = map.on("change:size", () => { if (!fitted) fitRoute(); });
  return {
    map,
    fitRoute,
    updateRoute(route) {
      road.setGeometry(routeGeometry(route));
      pickup.setGeometry(new Point(fromLonLat(route.pickupPosition ?? route.line[0])));
      destination.setGeometry(new Point(fromLonLat(route.destination)));
      if (!fitted) fitRoute();
    },
    updatePosition(position, heading) {
      current.setGeometry(position ? new Point(fromLonLat(position)) : undefined);
      if (Number.isFinite(heading)) arrow.setRotation(heading * Math.PI / 180);
      current.setStyle(Number.isFinite(heading) ? [currentStyle, headingStyle] : currentStyle);
    },
    recenter(position) {
      view.setCenter(fromLonLat(position));
      if (view.getZoom() < 15) view.setZoom(15);
    },
    zoom(step) { view.setZoom(view.getZoom() + step); },
    dispose() {
      unByKey(sizeListener);
      map.dispose();
    },
  };
}

export function loadStreetBasemap(map, update) {
  const controller = new AbortController();
  const layers = new LayerGroup();
  map.getLayers().insertAt(0, layers);
  const descriptor = streetStyleUrl(origin);
  let failure = false;
  let shown = false;
  const subscriptions = [];

  function report(status) {
    if (controller.signal.aborted) return;
    failure = true;
    update(mapFailure(status));
  }

  async function fetchAsset(value, resource) {
    const url = authorizeMapAsset(value, origin, key);
    try {
      const response = await fetch(url, {
        credentials: "omit", redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });
      if (response.ok) return response;
      report(response.status);
      if (resource === "SpriteImage") return response;
      throw new Error("Map asset request failed.");
    } catch (error) {
      if (!failure) report();
      // The style adapter handles failed sprite image decodes separately from road and text layers.
      if (resource === "SpriteImage") return new Response(null, { status: 503 });
      throw error;
    }
  }

  (async () => {
    const style = await (await fetchAsset(descriptor, "Style")).json();
    controller.signal.throwIfAborted();
    // Keep the provider's label hierarchy while letting Canvas avoid overlapping text.
    for (const layer of style.layers) {
      if (layer.type === "symbol" && layer.layout?.["text-field"]) {
        layer.layout["text-allow-overlap"] = false;
        layer.layout["text-ignore-placement"] = false;
      }
    }
    const styleBase = new URL(descriptor);
    styleBase.search = "";
    await apply(layers, style, {
      styleUrl: styleBase.href,
      transformRequest: fetchAsset, webfonts: false,
    });
    controller.signal.throwIfAborted();
    for (const layer of layers.getLayers().getArray()) {
      const source = layer.getSource?.();
      if (!source) continue;
      subscriptions.push(source.on("tileloadend", () => {
        if (!shown && !failure && !controller.signal.aborted) {
          shown = true;
          update(null);
        }
      }), source.on("tileloaderror", () => { if (!failure) report(); }));
    }
  })().catch(() => { if (!failure) report(); });

  return () => {
    controller.abort();
    unByKey(subscriptions);
    map.removeLayer(layers);
  };
}
