"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { groupByDate } from "../../../../backend/shared/calendar.mjs";
import { attendanceInstant, byAttendance, departureInstant, destinationOf, isArrival, routeProgress } from "../../../../backend/shared/travel.mjs";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import Field from "@/components/workspace/Field";
import { EventAccessNotice, EventError } from "@/components/events/EventStates";
import { useEventAccess, useEvents, useEventMutation } from "@/hooks/useEvents";
import { useWorkspaceMutation, useWorkspaceQuery } from "@/hooks/useWorkspace";
import { editPlan } from "@/services/events.service";
import { workspaceRequest } from "@/services/workspace";
import { emptyPlan } from "@/lib/event-schema.mjs";
import { formatDate, formatTimestamp } from "@/lib/dashboard-dates";
import { navigationEstimate, reliableHeading } from "./navigation-session.mjs";
import "./navigation.css";

const RouteMap = dynamic(() => import("./RouteMap"), { ssr: false, loading: () => <p role="status">Loading map…</p> });
const request = (path, body) => workspaceRequest("/navigation/" + path, { method: "POST", body });
const minutesOf = ({ seconds }) => Math.ceil(seconds / 60);
const labelTime = (value) => value ? formatTimestamp(value) : "Unavailable";
const activeEvent = (event) => event.status === "planned" && event.plan?.attendanceStatus !== "skipping";
const routeBody = (event, route, extra) => ({
  version: event.version, giftRequired: event.giftRequired,
  plan: { ...emptyPlan, ...event.plan, ...extra, routeMinutes: minutesOf(route), routeDestination: route.destination },
});

async function resolve(address) {
  if (!address.trim()) throw new Error("Enter an address before calculating a route.");
  const places = await request("geocode", { address });
  if (!places.length) throw new Error("No places found. Enter a more complete address.");
  return places;
}

function DayRoutes({ events }) {
  const [segments, setSegments] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = useEventMutation(({ event, route, previous }) => editPlan(event.id,
    routeBody(event, route, { routeFromEventId: previous.id, routeFromDestination: destinationOf(previous).slice(0, 500) })));

  async function estimate() {
    setBusy(true);
    setError(null);
    setSegments([]);
    const rows = [];
    try {
      let origin = (await resolve(destinationOf(events[0])))[0];
      for (let i = 1; i < events.length; i++) {
        const event = events[i];
        const previous = events[i - 1];
        const destination = (await resolve(destinationOf(event)))[0];
        const route = await request("route", { origin: origin.position, destination: destination.position, mode: event.plan?.travelMode ?? "Car" });
        rows.push({ previous, event, route });
        origin = destination;
      }
    } catch (failure) {
      setError(failure);
    } finally {
      setSegments(rows);
      setBusy(false);
    }
  }

  return <div className="mt-3 grid gap-2">
    <div><Button onClick={estimate} disabled={busy || events.length > 12 || events.some((event) => !destinationOf(event))}>
      {busy ? "Calculating…" : "Estimate travel between events"}</Button></div>
    {events.some((event) => !destinationOf(event)) && <p className="jm-muted">Add a destination to every event before estimating day travel.</p>}
    {events.length > 12 && <p className="jm-muted">Estimate individually when there are more than 12 events.</p>}
    <EventError error={error ?? save.error} />
    {segments.map(({ previous, event, route }) => {
      const departure = departureInstant(event, minutesOf(route));
      const gap = previous.endsAt ? Date.parse(attendanceInstant(event)) - Date.parse(previous.endsAt) : null;
      const conflict = gap !== null && gap < (minutesOf(route) + (event.plan?.bufferMinutes ?? 15)) * 60_000;
      const current = events.find(({ id }) => id === event.id) ?? event;
      const saved = current.plan?.routeFromEventId === previous.id && current.plan?.routeMinutes === minutesOf(route);
      return <div className="rounded-md border border-[var(--jm-line)] p-3" key={event.id}>
        <p>{previous.name} to {event.name} · {minutesOf(route)} min · Depart {labelTime(departure)}</p>
        {conflict && <p role="status" className="jm-muted">{gap < 0 ? "Schedules overlap." : "Insufficient travel time before attendance."}</p>}
        {gap === null && <p className="jm-muted">Add the first event’s end time to check the travel gap.</p>}
        <Button disabled={save.isPending || saved || current.version !== event.version}
          onClick={() => save.mutate({ event, route, previous })}>
          {saved ? "Travel saved" : current.version !== event.version ? "Recalculate after event changes" : "Save travel to plan"}
        </Button>
      </div>;
    })}
  </div>;
}

function NavigationView({ children, onExit }) {
  const dialog = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} aria-label="Route navigation"
    onCancel={(event) => { event.preventDefault(); onExit(); }}
    className="nav-live-screen">
    <div className="nav-live-layout">{children}</div>
  </dialog>;
}

function EventRoute({ event, demo, city }) {
  const [pickupInput, setPickup] = useState(null);
  const pickup = pickupInput ?? (event.plan?.pickup || event.pickup || city || "");
  const [destination, setDestination] = useState(destinationOf(event));
  const [mode, setMode] = useState(event.plan?.travelMode ?? "Car");
  const [buffer, setBuffer] = useState(event.plan?.bufferMinutes ?? 15);
  const [places, setPlaces] = useState([]);
  const [choice, setChoice] = useState("");
  const [position, setPosition] = useState(null);
  const [heading, setHeading] = useState(null);
  const [useCurrent, setUseCurrent] = useState(false);
  const [route, setRoute] = useState(null);
  const [showNavigation, setShowNavigation] = useState(false);
  const navigationOpen = useRef(false);
  const [busy, setBusy] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [arrived, setArrived] = useState(null);
  const [error, setError] = useState(null);
  const matches = useRef(0);
  const notifying = useRef(false);
  const reroute = useRef(null);
  const lastReroute = useRef(0);
  const [recalculating, setRecalculating] = useState(false);
  const [progress, setProgress] = useState(null);
  const arrivalTargetSaved = route && String(event.plan?.routeDestination) === String(route.destination);
  const savedRoute = Boolean(route && event.plan?.routeMinutes === minutesOf(route)
    && String(event.plan?.routeDestination) === String(route.destination)
    && (event.plan?.destination || destinationOf(event)) === destination && event.plan?.travelMode === mode
    && !event.plan?.routeFromEventId);
  const save = useEventMutation(() => editPlan(event.id, routeBody(event, route, {
    pickup, destination, travelMode: mode, bufferMinutes: buffer, routeFromEventId: null, routeFromDestination: null,
  })));
  const arrival = useWorkspaceMutation((point) => request("arrival", { eventId: event.id, ...point }), [["notifications"], ["reminders"], ["events"]]);

  const recordPosition = useEffectEvent(({ coords, timestamp }) => {
    const point = [coords.longitude, coords.latitude];
    if (!(coords.accuracy > 0 && coords.accuracy <= 50) || !point.every(Number.isFinite)) return;
    setPosition(point);
    setHeading(reliableHeading(coords));
    if (notifying.current || !route) return;
    const current = routeProgress(route.line, point);
    setProgress({ ...current, timestamp });
    if (current.distanceFromLine > 100 && timestamp - lastReroute.current > 45_000 && !reroute.current) {
      lastReroute.current = timestamp;
      const controller = new AbortController();
      reroute.current = controller;
      setRecalculating(true);
      workspaceRequest("/navigation/route", {
        method: "POST", body: { origin: point, destination: route.destination, mode }, signal: controller.signal,
      }).then((recalculated) => {
        if (!controller.signal.aborted) {
          setProgress(null);
          setRoute({ ...recalculated, label: route.label, pickupLabel: route.pickupLabel, pickupPosition: route.pickupPosition });
        }
      }, (failure) => { if (!controller.signal.aborted) setError(failure); })
        .finally(() => {
          if (reroute.current === controller) {
            reroute.current = null;
            setRecalculating(false);
          }
        });
    }
    if (!arrivalTargetSaved) return;
    matches.current = isArrival(point, route.destination, coords.accuracy) ? matches.current + 1 : 0;
    if (matches.current < 2) return;
    notifying.current = true;
    arrival.mutate({ position: point, accuracy: coords.accuracy }, {
      onSuccess: (result) => { setArrived(result); setTracking(false); },
      onError: () => { setTracking(false); notifying.current = false; },
    });
  });

  useEffect(() => {
    if (!tracking || demo) return;
    matches.current = 0;
    notifying.current = false;
    const watch = navigator.geolocation.watchPosition((value) => recordPosition(value),
      () => { setError(new Error("Location tracking stopped. Check location permission and accuracy.")); setTracking(false); },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 });
    return () => {
      navigator.geolocation.clearWatch(watch);
      reroute.current?.abort();
      reroute.current = null;
    };
  }, [tracking, demo]);

  function openNavigation() {
    navigationOpen.current = true;
    setShowNavigation(true);
  }

  function exitNavigation() {
    navigationOpen.current = false;
    setShowNavigation(false);
    setTracking(false);
    setRecalculating(false);
    setProgress(null);
  }

  function resetRoute() { setRoute(null); setTracking(false); setArrived(null); setProgress(null); setRecalculating(false); }
  function locate() {
    setError(null);
    if (!navigator.geolocation || demo) {
      setError(new Error("Current location is unavailable here. Enter a pickup address."));
      return;
    }
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      resetRoute();
      setPosition([coords.longitude, coords.latitude]);
      setUseCurrent(true);
    }, () => setError(new Error("Location permission was denied or unavailable. Enter a pickup address.")),
    { enableHighAccuracy: true, maximumAge: 15_000, timeout: 10_000 });
  }

  async function estimate(searchOnly = false) {
    setError(null);
    setBusy(true);
    resetRoute();
    try {
      const options = searchOnly || !places.length ? await resolve(destination) : places;
      setPlaces(options);
      if (searchOnly) { setChoice("0"); return; }
      const target = options[Number(choice || 0)] ?? options[0];
      const start = useCurrent && position ? { position, label: "Current location" } : (await resolve(pickup))[0];
      setRoute({ ...(await request("route", { origin: start.position, destination: target.position, mode })),
        label: target.label, pickupLabel: start.label, pickupPosition: start.position });
      openNavigation();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const metrics = route && navigationEstimate(route, tracking ? progress : null);
  const eta = metrics && new Intl.DateTimeFormat("en-IN", {
    hour: "numeric", minute: "2-digit", timeZone: event.timeZone,
  }).format(new Date(metrics.arrivalTime));

  return <Card className="jm-panel grid gap-3">
    <h2 className="font-semibold">Route to {event.name}</h2>
    <p className="jm-muted">Attendance {labelTime(attendanceInstant(event))}. Travel times are estimates. Tracking works while this page is active and location is allowed.</p>
    <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); estimate(); }}>
      <fieldset disabled={busy || tracking} className="grid gap-3 sm:grid-cols-2">
        <Field label="Pickup location" value={pickup} maxLength={500} onChange={(e) => { setPickup(e.target.value); setUseCurrent(false); resetRoute(); }} />
        <Field label="Destination" value={destination} required maxLength={500} onChange={(e) => { setDestination(e.target.value); setPlaces([]); setChoice(""); resetRoute(); }} />
        <div><Button onClick={locate} disabled={demo}>{useCurrent ? "Current location selected" : "Use my location"}</Button></div>
        <div><Button onClick={() => estimate(true)} disabled={destination.trim().length < 2}>Find destination</Button></div>
        {places.length > 0 && <Field as="select" label="Matching destination" value={choice || "0"} onChange={(e) => { setChoice(e.target.value); resetRoute(); }}>
          {places.map((place, index) => <option key={place.label + index} value={index}>{place.label}</option>)}
        </Field>}
        <Field as="select" label="Travel mode" value={mode} onChange={(e) => { setMode(e.target.value); resetRoute(); }}>
          <option value="Car">Car</option><option value="Pedestrian">Walk</option><option value="Scooter">Scooter</option><option value="Truck">Truck</option>
        </Field>
        <Field label="Travel buffer (minutes)" type="number" min="0" max="180" required value={buffer}
          onChange={(e) => setBuffer(Number(e.target.value))} />
      </fieldset>
      <div><Button type="submit" variant="primary" disabled={busy || tracking || (!pickup.trim() && !useCurrent)}>Navigate</Button></div>
    </form>
    <EventError error={error ?? save.error ?? arrival.error} />
    {busy && <p role="status">Requesting location estimates…</p>}
    {route && !showNavigation && <div><Button onClick={openNavigation}>Open route preview</Button></div>}
    {route && showNavigation && <NavigationView onExit={exitNavigation}>
      <div className="nav-live-map">
        <RouteMap route={route} demo={demo} position={tracking ? position : null} heading={tracking ? heading : null} />
      </div>
      <section className="nav-live-panel" aria-label="Navigation details">
        <div className="nav-live-header">
          <h2 title={event.name}>{event.name}</h2>
          <button type="button" className="nav-live-button nav-live-button-stop" onClick={exitNavigation}>Stop navigation</button>
        </div>
        <div className="nav-live-details">
          <dl className="nav-live-metrics">
            <div><dt>Distance left</dt><dd>{metrics.distanceKm} km</dd></div>
            <div><dt>Time left</dt><dd>{metrics.minutes} min</dd></div>
            <div><dt>ETA (estimate)</dt><dd>{eta}</dd></div>
          </dl>
          <dl className="nav-live-addresses">
            <div><dt>Pickup</dt><dd title={route.pickupLabel}>{route.pickupLabel}</dd></div>
            <div><dt>Destination</dt><dd title={route.label}>{route.label}</dd></div>
          </dl>
          <div className="nav-live-actions">
            <p role="status">{arrived ? (arrived.duplicate ? "Arrival already recorded." : "Arrival recorded.")
              : recalculating && tracking ? "Recalculating route…" : tracking ? (progress ? "Live GPS" : "Waiting for accurate GPS…")
              : "Route preview"}
              {arrived?.nextDeparture && " Next departure: " + labelTime(arrived.nextDeparture)}
              {arrived?.nextNeedsRoute && " Open the next event to finish its route."}</p>
            <EventError error={error ?? save.error ?? arrival.error} />
            {!tracking && !arrived && <>
              <button type="button" className="nav-live-button" onClick={() => save.mutate()}
                disabled={save.isPending || (savedRoute && event.plan?.bufferMinutes === buffer)}>Save route to plan</button>
              {demo ? <button type="button" className="nav-live-button" disabled={!savedRoute || arrival.isPending}
                onClick={() => arrival.mutate({ position: route.destination, accuracy: 5 }, { onSuccess: setArrived })}>Simulate arrival</button>
                : <button type="button" className="nav-live-button nav-live-button-primary" disabled={save.isPending} onClick={() => {
                  if (!navigator.geolocation) {
                    setError(new Error("Location tracking is unavailable in this browser."));
                    return;
                  }
                  setError(null);
                  lastReroute.current = 0;
                  setHeading(null);
                  if (arrivalTargetSaved) setTracking(true);
                  else save.mutate(undefined, { onSuccess: () => { if (navigationOpen.current) setTracking(true); } });
                }}>{arrivalTargetSaved ? "Start live navigation" : "Save route and start live navigation"}</button>}
            </>}
          </div>
        </div>
      </section>
    </NavigationView>}
  </Card>;
}

export default function NavigationPage({ eventId }) {
  const detail = Boolean(eventId);
  const access = useEventAccess();
  const events = useEvents();
  const preferences = useWorkspaceQuery(["preferences"], access.connected ? "/me" : null);
  const asOf = events.dataUpdatedAt;
  const planned = (events.data ?? []).filter((event) => activeEvent(event)
    && (detail || Date.parse(attendanceInstant(event)) >= asOf)).sort(byAttendance);
  const event = detail ? planned.find(({ id }) => id === eventId) : null;
  return <div className="grid gap-5">
    {detail && <div><Button href="/dashboard/navigation">All navigation</Button></div>}
    <h1 className="text-2xl font-semibold">Navigation</h1>
    {access.local && <p className="jm-data-notice">Development demo · Routes and arrival are simulated.</p>}
    {!access.ready ? <EventAccessNotice {...access} /> : <>
      {events.isLoading && <p role="status">Loading planned events…</p>}
      <EventError error={events.error} reload={() => events.refetch()} />
      {detail ? event ? <EventRoute key={event.id} event={event} demo={access.local} city={preferences.data?.city} />
        : events.isSuccess && <p>No active plan found for this event.</p>
        : <>
          {events.isSuccess && !planned.length && <p>No planned events to navigate.</p>}
          {groupByDate(planned).map(([date, list]) => <Card className="jm-panel" key={date}>
            <h2 className="font-semibold">{formatDate(date)}</h2>
            <ul className="divide-y divide-[var(--jm-line)]">
              {list.map((event) => <li className="flex flex-wrap items-center justify-between gap-2 py-2" key={event.id}>
                <div><strong>{event.name}</strong><p className="jm-muted">{event.plan?.attendanceTime || event.startTime} · {destinationOf(event) || "Destination needed"}</p>
                  {departureInstant(event) && <p className="jm-muted">Depart {labelTime(departureInstant(event))}</p>}</div>
                <Button href={"/dashboard/navigation/" + event.id}>Open route</Button>
              </li>)}
            </ul>
            {list.length > 1 && <DayRoutes events={list} />}
          </Card>)}
        </>}
    </>}
  </div>;
}
