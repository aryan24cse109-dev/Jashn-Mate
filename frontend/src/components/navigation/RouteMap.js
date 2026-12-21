"use client";

import { useEffect, useRef, useState } from "react";
import "ol/ol.css";
import { createStreetMap, loadStreetBasemap, streetMapConfigured } from "./street-map.mjs";

const loading = "Loading Amazon Location street map…";

function StreetMap({ route, position, heading }) {
  const target = useRef(null);
  const renderer = useRef(null);
  const [message, setMessage] = useState(loading);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const map = createStreetMap(target.current);
    renderer.current = map;
    return () => {
      renderer.current = null;
      map.dispose();
    };
  }, []);

  useEffect(() => { renderer.current?.updateRoute(route); }, [route]);
  useEffect(() => { renderer.current?.updatePosition(position, heading); }, [position, heading]);
  useEffect(() => {
    if (!renderer.current) return;
    return loadStreetBasemap(renderer.current.map, setMessage);
  }, [attempt]);

  return <>
    <div ref={target} className="nav-live-map-target" tabIndex={0} role="region"
      aria-label={"Street map. Route from " + route.pickupLabel + " to " + route.label + ". Use arrow keys to pan."} />
    <div className="nav-live-map-tools" role="group" aria-label="Map controls">
      <button type="button" className="nav-live-button" aria-label="Zoom in" onClick={() => renderer.current?.zoom(1)}>+</button>
      <button type="button" className="nav-live-button" aria-label="Zoom out" onClick={() => renderer.current?.zoom(-1)}>−</button>
      <button type="button" className="nav-live-button" onClick={() => renderer.current?.fitRoute()}>Fit route</button>
      <button type="button" className="nav-live-button" disabled={!position} aria-label="Recenter on current location"
        onClick={() => renderer.current?.recenter(position)}>Recenter</button>
    </div>
    {message && <div className="nav-live-map-message">
      <p role="status">{message}</p>
      {message !== loading && <button type="button" className="nav-live-button" onClick={() => {
        setMessage(loading);
        setAttempt((value) => value + 1);
      }}>Retry street map</button>}
    </div>}
  </>;
}

export default function RouteMap({ route, position, heading, demo }) {
  if (demo) return <p className="nav-live-map-message">Live maps are unavailable in the local workspace.</p>;
  if (!streetMapConfigured) return <p className="nav-live-map-message" role="alert">
    The route is ready, but the Amazon Location map key or region is missing.
  </p>;
  return <StreetMap route={route} position={position} heading={heading} />;
}
