import { GeoPlacesClient, GeocodeCommand } from "@aws-sdk/client-geo-places";
import { GeoRoutesClient, CalculateRoutesCommand } from "@aws-sdk/client-geo-routes";
import { coordinates } from "./workspace-schema.mjs";
import { HttpError } from "./http.mjs";

const region = process.env.LOCATION_REGION || process.env.AWS_REGION;
const places = new GeoPlacesClient({ region });
const routes = new GeoRoutesClient({ region });

export async function geocode(input, signal) {
  const result = await places.send(new GeocodeCommand({ QueryText: input.address, MaxResults: 5 }), { abortSignal: signal ?? AbortSignal.timeout(7000) });
  return (result.ResultItems ?? []).flatMap((item) => coordinates.safeParse(item.Position).success
    ? [{ position: item.Position, label: item.Address?.Label || item.Title || input.address, score: item.MatchScores?.Overall }] : []);
}

export async function calculate({ origin, destination, mode }, signal) {
  const result = await routes.send(new CalculateRoutesCommand({
    Origin: origin, Destination: destination, TravelMode: mode,
    LegGeometryFormat: "Simple", LegAdditionalFeatures: ["Summary"],
  }), { abortSignal: signal ?? AbortSignal.timeout(9000) });
  const route = result.Routes?.[0];
  const line = route?.Legs?.flatMap((leg) => leg.Geometry?.LineString ?? []) ?? [];
  if (!Number.isFinite(route?.Summary?.Distance) || !Number.isFinite(route.Summary.Duration) || route.Summary.Duration < 0 || route.Summary.Distance < 0 || line.length < 2 || line.some((point) => !coordinates.safeParse(point).success)) {
    throw new HttpError(422, "ROUTE_UNAVAILABLE", "No route was found for those locations and travel mode.");
  }
  return { line, distance: route.Summary.Distance, seconds: route.Summary.Duration, destination,
    origin: line[0], estimatedAt: new Date().toISOString() };
}

