"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeft, Gift, PartyPopper, Users } from "lucide-react";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Badge from "@/components/ui/Badge";
import Field from "@/components/workspace/Field";
import { useDashboardSession } from "@/components/layout/DashboardSession";
import CreateEvent from "./CreateEvent";
import OrganiserDashboard from "./OrganiserDashboard";
import ParticipantDashboard from "./ParticipantDashboard";
import { celebrate } from "@/lib/celebrate";
import { inr, stageOf } from "@/lib/santa-store";
import {
  createBody, useSantaAction, useSantaCreate, useSantaDelete, useSantaExchange, useSantaJoin, useSantaList, useSantaPreview,
} from "@/services/santa";
import "./santa.css";

const errorText = (error) => error?.message ?? "";

function JoinFlow({ initialCode, user, onBack, onJoined }) {
  const [code, setCode] = useState(initialCode);
  const [lookup, setLookup] = useState(initialCode.length === 6 ? initialCode : "");
  const [step, setStep] = useState(0);
  const [name, setName] = useState(user?.name ?? "");
  const email = user?.email ?? "";
  const preview = useSantaPreview(lookup);
  const join = useSantaJoin(lookup);
  const event = preview.data;
  const shown = event ? Math.max(step, 1) : 0;

  function find(e) {
    e.preventDefault();
    setStep(0);
    setLookup(code.trim().toUpperCase());
  }

  function submit(e) {
    e.preventDefault();
    join.mutate({ name: name.trim(), email }, { onSuccess: ({ id }) => onJoined(id) });
  }

  return (
    <div className="jm-santa">
      <Button variant="text" onClick={onBack}><ArrowLeft aria-hidden="true" /> Back</Button>
      <h1 className="jm-santa-title">Join Secret Santa</h1>
      <Card className="jm-santa-panel">
        {shown === 0 && <form className="grid gap-3" onSubmit={find}>
          <Field label="Invitation code" value={code} maxLength={6} placeholder="K7M2QX" onChange={(e) => setCode(e.target.value.toUpperCase())} />
          <p className="jm-muted text-sm">Enter the code, or open the invitation link your organiser sent.</p>
          <div><Button type="submit" variant="primary" disabled={code.trim().length !== 6 || preview.isFetching}>Find event</Button></div>
          {lookup && preview.isFetching && <p role="status" className="jm-muted">Looking up the code…</p>}
          {preview.error && <p role="alert" className="jm-santa-error">{errorText(preview.error)}</p>}
        </form>}

        {shown === 1 && <div className="grid gap-3">
          <h2 className="jm-santa-sub">{event.name}</h2>
          <dl className="jm-santa-review">
            <div><dt>Organiser</dt><dd>{event.organiser}</dd></div>
            <div><dt>Gift budget</dt><dd>{inr(event.budgetMin)} to {inr(event.budgetMax)}</dd></div>
            <div><dt>Deadlines</dt><dd>Register by {event.dates.close || "no date set"}, reveal {event.dates.reveal || "to be set"}, exchange {event.dates.exchange || "to be set"}</dd></div>
            <div><dt>Rules</dt><dd>{event.giftKind} gifts · {event.delivery}{event.restrictions && " · " + event.restrictions}</dd></div>
          </dl>
          {event.joined ? <>
            <p className="jm-muted">You have already joined this Secret Santa.</p>
            <div><Button variant="primary" onClick={() => onJoined(event.id)}>Go to my dashboard</Button></div>
          </> : <>
            {event.closedReason && <p role="alert" className="jm-santa-error">{event.closedReason}</p>}
            <div><Button variant="primary" disabled={Boolean(event.closedReason)} onClick={() => setStep(2)}>Continue</Button></div>
          </>}
        </div>}

        {shown >= 2 && !event.joined && <form className="grid gap-3" onSubmit={submit}>
          <h2 className="jm-santa-sub">Join {event.name}</h2>
          <p className="jm-muted text-sm">Sign in with the account your organiser invited. Your account email links you to your invitation.</p>
          <Field label="Your name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          <Field type="email" label="Account email" value={email} readOnly />
          <div><Button type="submit" variant="primary" disabled={join.isPending || !name.trim() || !email}>
            <PartyPopper aria-hidden="true" /> Join event</Button></div>
          {join.error && <p role="alert" className="jm-santa-error">{errorText(join.error)}</p>}
        </form>}
      </Card>
    </div>
  );
}

function Exchange({ id, as, onBack, onSwitch }) {
  const query = useSantaExchange(id);
  const act = useSantaAction(id);
  const remove = useSantaDelete();
  const event = query.data;
  if (query.isLoading) return <div className="jm-santa"><p role="status">Loading Secret Santa…</p></div>;
  if (!event || [403, 404].includes(query.error?.status)) return <div className="jm-santa">
    <Button variant="text" onClick={onBack}><ArrowLeft aria-hidden="true" /> Back</Button>
    <p role="alert" className="jm-santa-error">{errorText(query.error) || "This Secret Santa is no longer available."}</p>
  </div>;
  if (as === "org" && event.role.organiser) {
    return <OrganiserDashboard event={event} act={act} onBack={onBack} deleting={remove.isPending} deleteError={remove.error}
      onDelete={() => remove.mutate(id, { onSuccess: onBack })} onOpenMine={event.role.participantId ? () => onSwitch("me") : null} />;
  }
  if (event.role.participantId) {
    return <ParticipantDashboard event={event} act={act} onBack={onBack} onOpenOrganiser={event.role.organiser ? () => onSwitch("org") : null} />;
  }
  return <OrganiserDashboard event={event} act={act} onBack={onBack} deleting={remove.isPending} deleteError={remove.error} onDelete={() => remove.mutate(id, { onSuccess: onBack })} />;
}

export default function SecretSantaApp() {
  const { user } = useDashboardSession();
  const list = useSantaList();
  const create = useSantaCreate();
  const creation = useRef(null);
  const [view, setView] = useState({ name: "home" });
  const [dismissed, setDismissed] = useState(false);
  const urlCode = useSyncExternalStore(() => () => {}, () => new URLSearchParams(window.location.search).get("code") ?? "", () => "");
  const home = () => { setDismissed(true); setView({ name: "home" }); };

  // The dashboard remounts once the session check finishes; wait for it so nothing typed here is lost.
  if (!user) return <div className="jm-santa"><p role="status" className="jm-muted">Loading Secret Santa…</p></div>;

  if (urlCode && !dismissed && view.name === "home") {
    return <JoinFlow initialCode={urlCode.toUpperCase()} user={user} onBack={home}
      onJoined={(eventId) => { setDismissed(true); setView({ name: "exchange", eventId, as: "me" }); }} />;
  }
  if (view.name === "create") {
    return <CreateEvent onCancel={home} busy={create.isPending} error={errorText(create.error)}
      onPublish={(event) => {
        const body = createBody(event, user?.name);
        const signature = JSON.stringify(body);
        if (creation.current?.signature !== signature) creation.current = { signature, id: crypto.randomUUID() };
        create.mutate({ ...body, requestId: creation.current.id }, {
          onSuccess: (created) => {
            creation.current = null;
            celebrate();
            setView({ name: "exchange", eventId: created.id, as: "org" });
          },
        });
      }} />;
  }
  if (view.name === "join") {
    return <JoinFlow initialCode="" user={user} onBack={home} onJoined={(eventId) => setView({ name: "exchange", eventId, as: "me" })} />;
  }
  if (view.name === "exchange") {
    return <Exchange key={view.eventId + view.as} id={view.eventId} as={view.as} onBack={home}
      onSwitch={(as) => setView({ ...view, as })} />;
  }

  return (
    <div className="jm-santa">
      <section className="jm-santa-hero">
        <h1 className="jm-santa-title">Secret Santa</h1>
        <p>Welcome! Make your gift exchange memorable.</p>
      </section>
      <div className="jm-santa-choices">
        <button type="button" onClick={() => { create.reset(); creation.current = null; setView({ name: "create" }); }} className="jm-santa-choice" data-tone="red">
          <Gift aria-hidden="true" /><b>Create Secret Santa</b><span>For organisers</span></button>
        <button type="button" onClick={() => setView({ name: "join" })} className="jm-santa-choice" data-tone="green">
          <Users aria-hidden="true" /><b>Join Secret Santa</b><span>For participants</span></button>
      </div>
      {list.isLoading && <p role="status" className="jm-muted">Loading your Secret Santa events…</p>}
      {list.error && <p role="alert" className="jm-santa-error">{errorText(list.error)}</p>}
      {list.data?.length > 0 && <div className="grid gap-3">
        <h2 className="jm-santa-sub">Your events</h2>
        <ul className="jm-santa-people">{list.data.map((e) => <li key={e.id}>
          <span>{e.name}<small>{e.participants} participants{e.role.organiser && " · code " + e.code}</small></span>
          <Badge tone={e.status === "open" ? "gold" : "pine"}>{stageOf(e)}</Badge>
          {e.role.organiser && <Button onClick={() => setView({ name: "exchange", eventId: e.id, as: "org" })}>Manage</Button>}
          {e.role.participantId && <Button onClick={() => setView({ name: "exchange", eventId: e.id, as: "me" })}>My Santa</Button>}
        </li>)}</ul>
      </div>}
    </div>
  );
}
