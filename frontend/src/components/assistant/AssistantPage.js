"use client";

import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEventAccess, useEvents } from "@/hooks/useEvents";
import { useWorkspaceMutation, useWorkspaceQuery } from "@/hooks/useWorkspace";
import { workspaceRequest } from "@/services/workspace";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import Field from "@/components/workspace/Field";
import ConversationHistory from "./ConversationHistory";
import PlanVoice from "@/components/planner/PlanVoice";
import { EventAccessNotice, EventError } from "@/components/events/EventStates";

function text(value) {
  return typeof value === "string" ? value : "";
}

function PlanFields({ value }) {
  return <ul className="list-disc space-y-1 pl-5">
    {Object.entries(value).filter(([key]) => key !== "version").map(([key, item]) =>
      <li key={key}><span className="font-medium">{key.replace(/[A-Z]/g, (letter) => " " + letter.toLowerCase())}</span>{" "}
        {item && typeof item === "object" && !Array.isArray(item) ? <PlanFields value={item} />
          : Array.isArray(item) ? item.map((entry) => typeof entry === "string" ? entry : entry.label).join(", ")
            : String(item ?? "Unspecified")}</li>)}
  </ul>;
}

export default function AssistantPage({ initial }) {
  const access = useEventAccess();
  const events = useEvents();
  const [kind, setKind] = useState(["festival", "gift"].includes(initial.kind) ? initial.kind : "event");
  const [eventId, setEventId] = useState(text(initial.eventId));
  const [giftId, setGiftId] = useState(text(initial.giftId));
  const [year, setYear] = useState(text(initial.year));
  const [festivalGift, setFestivalGift] = useState(initial.kind === "gift" && Boolean(initial.festivalId));
  const [festivalId, setFestivalId] = useState(text(initial.festivalId));
  const [fresh, setFresh] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState(text(initial.session));
  const [message, setMessage] = useState("");
  const [mode, setMode] = useState("chat");
  const [additional, setAdditional] = useState(null);
  const [giftEventId, setGiftEventId] = useState("");
  const [giftCategory, setGiftCategory] = useState("technology");
  const [budget, setBudget] = useState("");
  const [voice, setVoice] = useState(false);
  const client = useQueryClient();
  const attempt = useRef(null);
  const sending = useRef(false);
  const festivalPath = year && (kind === "festival" || (kind === "gift" && festivalGift)) ? "/festivals?year=" + encodeURIComponent(year) : null;
  const catalog = useWorkspaceQuery(["festivals", year], festivalPath);
  const isFestival = kind === "festival" || (kind === "gift" && festivalGift);
  const target = isFestival ? { kind, festivalId, year: Number(year), ...(kind === "gift" && giftId && { giftId }) }
    : { kind, eventId, ...(kind === "gift" && giftId && { giftId }) };
  const validTarget = isFestival ? Boolean(festivalId && Number(year) >= 1900 && Number(year) <= 2100) : Boolean(eventId);
  const targetKey = JSON.stringify(target);
  const event = events.data?.find(({ id }) => id === eventId);
  const sameDay = (events.data ?? []).filter((item) =>
    item.id !== eventId && item.status === "planned" && item.date === event?.date);
  const queryKey = ["assistant-session", targetKey, activeSessionId];
  const sessionPath = activeSessionId ? "/assistant/sessions/" + encodeURIComponent(activeSessionId)
    : "/assistant/sessions/current?target=" + encodeURIComponent(targetKey);
  const sessions = useWorkspaceQuery(queryKey, validTarget && !fresh ? sessionPath : null,
    { enabled: access.ready, retry: false });
  const turns = useMutation({
    retry: false,
    onSettled: () => { sending.current = false; },
    mutationFn: (body) => workspaceRequest("/assistant/turns", { method: "POST", body, timeoutMs: 29_000 }),
  });
  const confirm = useWorkspaceMutation((id) => workspaceRequest("/assistant/drafts/" + id + "/confirm", {
    method: "POST", body: { confirm: true },
  }), [["assistant-session"], ["events"], ["calendar"], ["festivals"], ["gifts"], ["gift-targets"], ["festival-plan"], ["reminders"], ["notifications"]]);

  function clearConversation(startFresh = false) {
    setActiveSessionId("");
    setFresh(startFresh);
    setMessage("");
    setAdditional(null);
    setGiftEventId("");
    setBudget("");
    setMode("chat");
    attempt.current = null;
    turns.reset();
    confirm.reset();
  }

  const history = fresh ? [] : sessions.data?.history ?? [];
  const savedSelection = history.findLast((entry) => entry.eventIds)?.eventIds ?? [];
  const selectedIds = additional ?? savedSelection.filter((id) => id !== eventId);
  const selectedEvents = (events.data ?? []).filter(({ id }) => id === eventId || selectedIds.includes(id));

  function send(body) {
    if (sending.current) return;
    sending.current = true;
    const signature = JSON.stringify(body);
    if (attempt.current?.signature !== signature) attempt.current = {
      signature, id: crypto.randomUUID(), sessionId: sessions.data?.id || activeSessionId || crypto.randomUUID(),
    };
    const { id, sessionId } = attempt.current;
    turns.mutate({ id, sessionId, ...body }, {
      onSuccess: (entry) => {
        const proposals = entry.proposals ?? (entry.draftId ? [{ draftId: entry.draftId, target }] : []);
        const revised = new Set(proposals.map(({ target }) => JSON.stringify(target)));
        const drafts = { ...sessions.data?.drafts };
        for (const previous of history) {
          for (const item of previous.proposals ?? (previous.draftId ? [{ draftId: previous.draftId, target }] : [])) {
            if (drafts[item.draftId] === "pending" && revised.has(JSON.stringify(item.target))) {
              drafts[item.draftId] = "superseded";
            }
          }
        }
        for (const { draftId } of proposals) drafts[draftId] = "pending";
        client.setQueryData(["assistant-session", targetKey, sessionId], {
          ...sessions.data, id: sessionId, history: [...history.filter((turn) => turn.id !== entry.id), entry], drafts,
        });
        setActiveSessionId(sessionId);
        setFresh(false);
        setMessage("");
        attempt.current = null;
        client.invalidateQueries({ queryKey: ["assistant-session", targetKey] });
        client.invalidateQueries({ queryKey: ["assistant-history"] });
      },
    });
  }

  function submit(event) {
    event.preventDefault();
    if (turns.isPending || sessions.isLoading || sessions.isError || !validTarget || !message.trim()) return;
    const auto = !savedSelection.length && additional === null && sameDay.length === 1
      && /\b(both|two|same day|between events)\b/i.test(message) ? [sameDay[0].id] : [];
    const ids = selectedIds.length ? selectedIds : auto;
    send({ message, mode: mode === "gifts" ? "chat" : mode, target,
      ...(kind === "event" && ids.length > 0 && { eventIds: [eventId, ...ids] }),
      ...(mode === "gifts" && { giftSearch: { eventId: giftEventId || eventId, category: giftCategory, budget: Number(budget) } }),
    });
  }

  function selectGift(turnId, index) {
    send({ mode: "chat", target, message: "Select gift option " + (index + 1) + " for review.", giftChoice: { turnId, index } });
    setMode("chat");
  }

  const savedHref = kind === "gift" ? "/dashboard/gifts?target=" + encodeURIComponent(isFestival ? "FESTIVAL#" + year + "#" + festivalId : eventId)
    : isFestival ? "/dashboard/planner/festivals/" + festivalId + "/" + year : "/dashboard/planner/" + eventId;
  return <div className="grid gap-5">
    <h1 className="text-2xl font-semibold">AI Assistant</h1>
    {access.connected && access.ready && <ConversationHistory active={sessions.data?.id || activeSessionId} onDeleted={() => clearConversation(true)} />}
    {!access.ready ? <EventAccessNotice {...access} /> : <Card className="jm-panel">
      <form className="grid gap-3" onSubmit={submit}>
        <fieldset className="grid gap-3" disabled={turns.isPending || confirm.isPending}>
          <Field as="select" label="Planning context" value={kind} onChange={(event) => {
            setKind(event.target.value); setGiftId(""); clearConversation();
          }}>
            <option value="event">Personal event</option>
            <option value="festival">Festival &amp; holiday celebration</option>
            <option value="gift">Gift</option>
          </Field>
          {kind === "gift" && <label className="flex gap-2"><input type="checkbox" checked={festivalGift}
            onChange={(event) => { setFestivalGift(event.target.checked); setGiftId(""); clearConversation(); }} />Gift for a festival</label>}
          {kind === "festival" || (kind === "gift" && festivalGift) ? <>
            <Field label="Festival year" type="number" min="1900" max="2100" required value={year}
              onChange={(event) => { setYear(event.target.value); setFestivalId(""); clearConversation(); }} />
            <Field as="select" label="Celebration" required value={festivalId}
              onChange={(event) => { setFestivalId(event.target.value); clearConversation(); }}>
              <option value="">Select a celebration</option>
              {(catalog.data?.festivals ?? []).map((festival) =>
                <option value={festival.id} key={festival.id}>{festival.name} · {festival.date}</option>)}
            </Field>
            <EventError error={catalog.error} reload={() => catalog.refetch()} />
          </> : <Field as="select" label="Event" required value={eventId} onChange={(event) => {
            setEventId(event.target.value); setGiftId(""); clearConversation();
          }}>
            <option value="">Select an event</option>
            {(events.data ?? []).filter((event) => kind !== "gift" || event.giftRequired).map((event) =>
              <option key={event.id} value={event.id}>{event.name} · {event.date}</option>)}
          </Field>}
          {kind === "event" && event && sameDay.length > 0 && (
            <fieldset className="grid gap-2"><legend>Other events on {event.date}</legend>
              {sameDay.map(({ id, name, startTime }) => <label className="flex gap-2" key={id}>
                <input type="checkbox" checked={selectedIds.includes(id)}
                  disabled={!selectedIds.includes(id) && selectedIds.length >= 2}
                  onChange={(e) => setAdditional(e.target.checked
                    ? [...selectedIds, id]
                    : selectedIds.filter((value) => value !== id))} />{name} · {startTime}
              </label>)}
              <p className="jm-muted text-sm">Include up to two other events to check travel and timing.</p>
            </fieldset>
          )}
          <Field as="select" label="Action" value={mode} onChange={(event) => setMode(event.target.value)}>
            <option value="chat">Plan or refine</option>
            <option value="research">Research a public question</option>
            {kind === "event" && access.connected && <option value="gifts">Plan gifts in this conversation</option>}
          </Field>
          {mode === "research" && <p className="jm-muted">Enter a public search question. Avoid including private names or addresses.</p>}
          {mode === "gifts" && <div className="grid gap-3 sm:grid-cols-3">
            <Field as="select" label="Recipient event" value={giftEventId || eventId} onChange={(e) => setGiftEventId(e.target.value)}>
              {selectedEvents.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </Field>
            <Field as="select" label="Recipient interest" value={giftCategory} onChange={(e) => setGiftCategory(e.target.value)}>
              {["books", "technology", "art", "sports", "home", "food", "experiences"].map((category) =>
                <option key={category} value={category}>{category}</option>)}
            </Field>
            <Field label="Budget (INR)" type="number" required min="1" max="10000000" step="1" value={budget}
              onChange={(e) => setBudget(e.target.value)} />
          </div>}
          <Field as="textarea" label="Message" required rows={4} maxLength={3000}
            value={message} onChange={(event) => setMessage(event.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={!validTarget || sessions.isLoading || sessions.isError}>Send</Button>
            <Button onClick={() => setVoice(!voice)} aria-expanded={voice}>Voice input</Button>
            {sessions.data?.id && !fresh && <Button onClick={() => clearConversation(true)}>New conversation</Button>}
            {fresh && <Button onClick={() => clearConversation()}>Resume previous conversation</Button>}
          </div>
        </fieldset>
      </form>
      {voice && !turns.isPending && <PlanVoice onText={setMessage} />}
      {sessions.isLoading && <p role="status">Loading conversation…</p>}
      {turns.isPending && <p role="status">Working on your request…</p>}
      <EventError error={turns.error ?? confirm.error ?? sessions.error} reload={sessions.isError ? () => sessions.refetch() : undefined} />
      {turns.error?.requestId && <p className="jm-muted text-xs">Request ID: {turns.error.requestId}</p>}
      <ol className="grid gap-4">
        {history.map((entry) => <li key={entry.id} className="grid gap-2 border-t pt-3">
          <p className="font-semibold">{entry.question}</p>
          <p className="whitespace-pre-wrap">{entry.text}</p>
          {entry.researchUnavailable && <p className="jm-muted">Public search is unavailable. Recommendations are general guidance.</p>}
          {entry.researchText && <details>
            <summary className="cursor-pointer font-medium">Public research findings</summary>
            <p className="mt-2 whitespace-pre-wrap">{entry.researchText}</p>
          </details>}
          {entry.draftWarning && <p className="jm-muted">{entry.draftWarning}</p>}
          {entry.sources?.length > 0 && <ul aria-label="Research sources">
            {entry.sources.map((source) => <li key={source.url}>
              <a className="underline" href={source.url} target="_blank" rel="noreferrer">{source.title}</a>
            </li>)}
          </ul>}
          {entry.schedule?.length > 0 && <div className="rounded-md border border-[var(--jm-line)] p-3">
            <h3 className="font-semibold">Verified travel and timing</h3>
            <ul className="grid gap-2">
              {entry.schedule.map((leg) => <li key={leg.toId}>
                <strong>{leg.from} to {leg.to}</strong>{" · "}
                {leg.status === "feasible" ? "Feasible for both scheduled times" : leg.status === "conflict" ? "Schedule conflict" : "Feasibility unverified"}
                {leg.travelMinutes !== null && <p>{leg.travelMinutes} min travel · {leg.bufferMinutes} min buffer · {leg.source}</p>}
                {leg.departBy && <p>Leave by {new Intl.DateTimeFormat("en-IN", {
                  hour: "numeric", minute: "2-digit", timeZone: leg.timeZone,
                }).format(new Date(leg.departBy))} ({leg.timeZone})</p>}
              </li>)}
            </ul>
            <Button disabled={turns.isPending || confirm.isPending} onClick={() => setMode("gifts")}>Plan gifts for these events</Button>
          </div>}
          {entry.giftChoices?.map((choice, index) => <div className="rounded-md border border-[var(--jm-line)] p-3" key={index}>
            <h3 className="font-semibold">{choice.name}</h3>
            <p>{choice.reason}</p>
            {choice.store && <p>Purchasing option · {choice.store}</p>}
            <Button disabled={turns.isPending || confirm.isPending} onClick={() => selectGift(entry.id, index)}>Select gift for review</Button>
          </div>)}
          {(entry.proposals ?? (entry.draftId ? [{ draftId: entry.draftId, target, changes: entry.changes }] : [])).map((proposal) => {
            const status = sessions.data?.drafts?.[proposal.draftId];
            const gift = proposal.target.kind === "gift";
            const path = proposal.target.festivalId ? savedHref : gift
              ? "/dashboard/gifts?target=" + encodeURIComponent(proposal.target.eventId)
              : "/dashboard/planner/" + encodeURIComponent(proposal.target.eventId);
            if (status === "saved") return <div key={proposal.draftId} className="flex flex-wrap items-center gap-2">
              <p role="status">{gift ? "Gift saved." : "Plan saved."}{proposal.title && " " + proposal.title}</p>
              <Button href={path}>{gift ? "View saved gifts" : "View saved plan"}</Button>
            </div>;
            if (status !== "pending") return status === "superseded"
              ? <p key={proposal.draftId} className="jm-muted">Revised in a later message.</p>
              : <p key={proposal.draftId} className="jm-muted">This proposal has expired.</p>;
            return <div key={proposal.draftId} className="rounded-md border border-[var(--jm-line)] p-3">
              <details>
                <summary className="cursor-pointer font-medium">{gift ? "Review gift proposal" : "Review proposed plan"}{proposal.title && " · " + proposal.title}</summary>
                <PlanFields value={proposal.changes} />
              </details>
              {proposal.enablesGift && <p className="jm-muted">Saving also marks this event as requiring a gift.</p>}
              <Button className="mt-2" variant="primary" disabled={confirm.isPending || turns.isPending}
                onClick={() => confirm.mutate(proposal.draftId)}>{gift ? "Confirm and save gift" : "Confirm and save plan"}</Button>
            </div>;
          })}
        </li>)}
      </ol>
    </Card>}
  </div>;
}
