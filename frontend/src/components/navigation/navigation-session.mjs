export function reliableHeading({ heading, speed, accuracy }) {
  return Number.isFinite(heading) && heading >= 0 && heading < 360
    && Number.isFinite(speed) && speed >= 1 && accuracy > 0 && accuracy <= 50 ? heading : null;
}

export function navigationEstimate(route, progress) {
  const remaining = 1 - (progress?.fraction ?? 0);
  return {
    distanceKm: (route.distance * remaining / 1000).toFixed(1),
    minutes: Math.ceil(route.seconds * remaining / 60),
    arrivalTime: new Date((progress?.timestamp ?? Date.parse(route.estimatedAt))
      + route.seconds * remaining * 1000).toISOString(),
  };
}
