import { destinationOf } from "../shared/travel.mjs";
import { calculate, geocode } from "../shared/location.mjs";

const minute = 60_000;

export function calculateLeg(previous, event, route) {
  const startsAt = Date.parse(event.startsAt);
  const endsAt = Date.parse(previous.endsAt ?? "");
  const buffer = event.plan?.bufferMinutes ?? 15;
  const minutes = route ? Math.ceil(route.seconds / 60) : null;
  const departure = minutes === null ? null : startsAt - (minutes + buffer) * minute;
  const overlaps = Number.isFinite(endsAt) && endsAt > startsAt;
  return {
    fromId: previous.id, toId: event.id, from: previous.name, to: event.name,
    status: overlaps || (departure !== null && Number.isFinite(endsAt) && endsAt > departure)
      ? "conflict" : departure === null || !Number.isFinite(endsAt) ? "unavailable" : "feasible",
    travelMinutes: minutes, bufferMinutes: buffer,
    source: route?.source ?? null,
    departBy: departure !== null ? new Date(departure).toISOString() : null,
    timeZone: event.timeZone,
  };
}

export async function verifiedSchedule(events) {
  const ordered = [...events].sort((left, right) => left.startsAt.localeCompare(right.startsAt));
  const signal = AbortSignal.timeout(6500);
  const matches = new Map();
  const locate = (address) => {
    if (!matches.has(address)) matches.set(address, geocode({ address }, signal).then((options) => {
      const first = options[0];
      // A unique result or a clearly better high-scoring match can be used without picking for the user.
      if (options.length === 1 || (first?.score >= 0.85 && first.score - (options[1]?.score ?? 1) >= 0.15)) return first.position;
      return null;
    }));
    return matches.get(address);
  };

  return Promise.all(ordered.slice(1).map(async (event, index) => {
    const previous = ordered[index];
    const origin = destinationOf(previous);
    const destination = destinationOf(event);
    let route = null;
    const plan = event.plan;
    if (origin && destination && plan?.routeFromEventId === previous.id
        && plan.routeFromDestination === origin.slice(0, 500) && Number.isFinite(plan.routeMinutes)) {
      route = { seconds: plan.routeMinutes * 60, source: "Saved Amazon Location estimate" };
    } else if (origin && destination) {
      try {
        const [from, to] = await Promise.all([locate(origin), locate(destination)]);
        if (from && to) {
          const result = await calculate({ origin: from, destination: to, mode: plan?.travelMode ?? "Car" }, signal);
          route = { seconds: result.seconds, source: "Amazon Location estimate" };
        }
      } catch {
        // A missing or ambiguous route stays unknown. It never becomes a predicted travel time.
      }
    }
    return calculateLeg(previous, event, route);
  }));
}
