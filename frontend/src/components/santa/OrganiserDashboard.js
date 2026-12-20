"use client";

import { useState } from "react";
import { ArrowLeft, Bell, CalendarDays, Copy, Gift, Settings, Shuffle, Users, Eye, Trash2 } from "lucide-react";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Badge from "@/components/ui/Badge";
import Modal from "@/components/ui/Modal";
import Field from "@/components/workspace/Field";
import { celebrate } from "@/lib/celebrate";
import { giftStatuses, inr, stageOf } from "@/lib/santa-store";

const tabs = [
  ["overview", "Overview", Eye], ["people", "Participants", Users], ["draw", "Draw names", Shuffle],
  ["gifts", "Gift progress", Gift], ["schedule", "Event schedule", CalendarDays], ["reminders", "Send reminders", Bell],
  ["settings", "Event settings", Settings],
];
const bought = ["purchased", "wrapped", "delivered"];

export function inviteLink(event) {
  return (typeof window === "undefined" ? "" : window.location.origin) + "/dashboard/santa?code=" + event.code;
}

function SettingsForm({ event, act }) {
  const [draft, setDraft] = useState({
    name: event.name, giftTheme: event.giftTheme, budgetMin: event.budgetMin, budgetMax: event.budgetMax,
    restrictions: event.restrictions, limit: event.limit, allowLate: event.rules.allowLate,
  });
  const set = (key, value) => setDraft((d) => ({ ...d, [key]: value }));
  return <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); act.mutate({ action: "settings", patch: draft }); }}>
    <Field label="Event name" value={draft.name} maxLength={120} onChange={(e) => set("name", e.target.value)} />
    <Field label="Gift theme" value={draft.giftTheme} maxLength={120} onChange={(e) => set("giftTheme", e.target.value)} />
    <Field type="number" min="0" label="Minimum budget (INR)" value={draft.budgetMin} onChange={(e) => set("budgetMin", Number(e.target.value))} />
    <Field type="number" min="0" label="Maximum budget (INR)" value={draft.budgetMax} onChange={(e) => set("budgetMax", Number(e.target.value))} />
    <Field label="Restrictions" value={draft.restrictions} maxLength={500} onChange={(e) => set("restrictions", e.target.value)} />
    <Field type="number" min="3" max="50" label="Participant limit" value={draft.limit} onChange={(e) => set("limit", Number(e.target.value))} />
    <label className="jm-santa-check"><input type="checkbox" checked={draft.allowLate} onChange={(e) => set("allowLate", e.target.checked)} />Allow late registration</label>
    <div className="sm:col-span-2"><Button type="submit" variant="primary" disabled={act.isPending}>Save settings</Button></div>
  </form>;
}

function ScheduleForm({ event, act }) {
  const [dates, setDates] = useState(event.dates);
  return <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); act.mutate({ action: "settings", patch: { dates } }); }}>
    {[["open", "Registration opens"], ["close", "Registration closes"], ["reveal", "Assignment reveal"], ["exchange", "Gift exchange"]].map(([k, label]) =>
      <Field key={k} type="date" label={label} value={dates[k]} onChange={(e) => setDates({ ...dates, [k]: e.target.value })} />)}
    <div className="sm:col-span-2"><Button type="submit" variant="primary" disabled={act.isPending}>Save schedule</Button></div>
  </form>;
}

export default function OrganiserDashboard({ event, act, onBack, onDelete, onOpenMine, deleting = false, deleteError }) {
  const [tab, setTab] = useState("overview");
  const [confirm, setConfirm] = useState(null);
  const [copied, setCopied] = useState("");
  const [person, setPerson] = useState({ name: "", email: "" });
  const [note, setNote] = useState("");
  const drawn = ["drawn", "revealed", "completed"].includes(event.status);
  const locked = ["revealed", "completed"].includes(event.status);
  const joined = event.participants.filter((p) => p.joined).length;
  const purchased = event.participants.filter((p) => bought.includes(p.giftStatus)).length;
  const nameOf = (id) => event.participants.find((p) => p.id === id)?.name ?? "?";
  const run = (body, after) => act.mutate(body, { onSuccess: after });

  async function copy(label, text) {
    try { await navigator.clipboard.writeText(text); setCopied(label); } catch { setCopied("Copy failed. Select the text instead."); }
  }

  function confirmed() {
    const { kind, p } = confirm;
    setConfirm(null);
    if (kind === "cancel") onDelete();
    else if (kind === "remove") run({ action: "removeParticipant", participantId: p.id });
    else run({ action: "draw" }, celebrate);
  }

  const announce = (text) => run({ action: "announce", text });

  return (
    <div className="jm-santa">
      <Button variant="text" onClick={onBack}><ArrowLeft aria-hidden="true" /> All Secret Santa events</Button>
      <div className="jm-santa-head">
        <div><h1 className="jm-santa-title">{event.name}</h1>
          <p className="jm-muted">{event.type} · {event.theme} · {inr(event.budgetMin)} to {inr(event.budgetMax)}</p></div>
        <Badge tone={drawn ? "pine" : "gold"}>{stageOf(event)}</Badge>
      </div>
      {onOpenMine && <div><Button onClick={onOpenMine}><Gift aria-hidden="true" /> Open my participant view</Button></div>}

      <div className="jm-santa-tabs" role="tablist" aria-label="Organiser dashboard">
        {tabs.map(([id, label, Icon]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}><Icon size={16} aria-hidden="true" />{label}</button>
        ))}
      </div>

      <Card className="jm-santa-panel" role="tabpanel">
        {(act.error || deleteError) && <p role="alert" className="jm-santa-error">{(act.error ?? deleteError).message}</p>}
        {act.isSuccess && ["settings", "schedule"].includes(tab) && <p role="status" className="jm-muted text-sm">Saved for everyone.</p>}

        {tab === "overview" && <div className="grid gap-4">
          <div className="jm-santa-stats">
            <div><b>{event.participants.length}</b><span>Participants</span></div>
            <div><b>{joined}</b><span>Joined</span></div>
            <div><b>{drawn ? "Yes" : "No"}</b><span>Names drawn</span></div>
            <div><b>{event.dates.exchange || "-"}</b><span>Gift exchange</span></div>
          </div>
          <div className="jm-santa-invite">
            <div><small>Invitation code</small><b>{event.code}</b></div>
            <div className="min-w-0"><small>Invitation link</small><code>{inviteLink(event)}</code></div>
            <Button onClick={() => copy("Link copied", inviteLink(event))}><Copy aria-hidden="true" /> Copy link</Button>
            <Button onClick={() => copy("Code copied", event.code)}>Copy code</Button>
          </div>
          {copied && <p role="status" className="jm-muted text-sm">{copied}</p>}
          <p className="jm-muted text-sm">Assignments are private. Not even the organiser can see who is gifting to whom until a digital reveal.</p>
          {!event.role.participantId && <p className="jm-muted text-sm">Taking part yourself? Join with the code above, like everyone else.</p>}
          {event.announcements.length > 0 && <div><h2 className="jm-santa-sub">Announcements</h2>
            <ul className="jm-santa-people">{event.announcements.map((a) => <li key={a.id}><span>{a.text}<small>{new Date(a.at).toLocaleString("en-IN")}</small></span></li>)}</ul></div>}
        </div>}

        {tab === "people" && <div className="grid gap-4">
          {(!locked && (event.status === "open" || event.rules.allowLate)) ? (
            <form className="jm-santa-row" onSubmit={(e) => { e.preventDefault(); if (!person.name.trim()) return;
              run({ action: "addParticipant", name: person.name.trim(), email: person.email.trim() }, () => setPerson({ name: "", email: "" })); }}>
              <Field label="Name" value={person.name} maxLength={80} onChange={(e) => setPerson({ ...person, name: e.target.value })} />
              <Field type="email" label="Email (optional)" value={person.email} onChange={(e) => setPerson({ ...person, email: e.target.value })} />
              <Button type="submit" variant="primary" disabled={act.isPending || event.participants.length >= event.limit}>Add</Button>
            </form>) : <p className="jm-muted text-sm">{locked ? "Participants are locked after the reveal." : "Registration is closed. Removing someone before the reveal clears the draw."}</p>}
          {!locked && drawn && event.rules.allowLate && <p className="jm-muted text-sm">Adding someone after the draw clears it, so you will need to draw again.</p>}
          <ul className="jm-santa-people">
            {event.participants.map((p) => <li key={p.id}>
              <span>{p.name}<small>{p.email || "No email"}</small></span>
              <Badge tone={p.joined ? "pine" : "gold"}>{p.joined ? "Joined" : "Invited"}</Badge>
              <button type="button" aria-label={"Remove " + p.name} disabled={act.isPending || locked}
                onClick={() => (drawn ? setConfirm({ kind: "remove", p }) : run({ action: "removeParticipant", participantId: p.id }))}><Trash2 size={16} /></button>
            </li>)}
          </ul>
          {event.participants.length === 0 && <p className="jm-muted">No participants yet. Share the invitation link or add people above.</p>}
        </div>}

        {tab === "draw" && <div className="grid gap-4">
          <h2 className="jm-santa-sub">Draw names</h2>
          <p className="jm-muted text-sm">Run the draw only after registration closes and the list is final. It affects everyone, so you will be asked to confirm.</p>
          {event.status === "open" && <div><Button variant="primary" disabled={act.isPending} onClick={() => setConfirm({ kind: "draw" })}><Shuffle aria-hidden="true" /> Draw names</Button></div>}
          {event.status === "drawn" && <>
            <p><Badge tone="pine">Names drawn</Badge> Assignments are locked and private.</p>
            <div className="jm-santa-actions"><Button disabled={act.isPending} onClick={() => setConfirm({ kind: "redraw" })}>Redraw</Button></div>
            <h2 className="jm-santa-sub">Gift exchange reveal</h2>
            <div className="jm-santa-row">
              <Field as="select" label="Reveal mode" value={event.revealMode} onChange={(e) => run({ action: "settings", patch: { revealMode: e.target.value } })}>
                <option value="">Choose</option><option value="manual">Manual: participants guess their Santa</option><option value="digital">Digital: reveal on the website</option>
              </Field>
              <Button variant="primary" disabled={!event.revealMode || act.isPending} onClick={() => run({ action: "startReveal" })}>Start reveal</Button>
            </div>
          </>}
          {event.status === "revealed" && <>
            <p><Badge tone="gold">Reveal in progress</Badge> Mode: {event.revealMode}.</p>
            {event.revealMode === "digital" && <ul className="jm-santa-people">{Object.entries(event.assignments).map(([g, r]) =>
              <li key={g}><span>{nameOf(g)} gifted to {nameOf(r)}</span></li>)}</ul>}
            <div><Button variant="primary" disabled={act.isPending} onClick={() => run({ action: "complete" })}>Mark event completed</Button></div>
          </>}
          {event.status === "completed" && <p><Badge tone="pine">Event completed</Badge> {event.thanksCount} thank-you message(s) sent. Great exchange!</p>}
        </div>}

        {tab === "gifts" && <div className="grid gap-3">
          <h2 className="jm-santa-sub">Gift progress</h2>
          {!drawn ? <p className="jm-muted">Progress appears after the draw.</p> : <>
            <ul className="jm-santa-people">{event.participants.map((p) => <li key={p.id}><span>{p.name}</span><Badge tone={bought.includes(p.giftStatus) ? "pine" : "gold"}>{giftStatuses[p.giftStatus]}</Badge></li>)}</ul>
            <div className="jm-progress" role="progressbar" aria-valuemin={0} aria-valuemax={event.participants.length} aria-valuenow={purchased} aria-label="Gifts purchased">
              <span style={{ width: (event.participants.length ? purchased / event.participants.length * 100 : 0) + "%" }} />
            </div></>}
        </div>}

        {tab === "schedule" && <ScheduleForm key={event.updatedAt} event={event} act={act} />}

        {tab === "reminders" && <div className="grid gap-3">
          <h2 className="jm-santa-sub">Send reminders and announcements</h2>
          <div className="jm-santa-actions">
            {[["Registration closes on " + (event.dates.close || "the closing date") + ". Join before then!", "Registration deadline"],
              ["Gifts are due by " + (event.dates.exchange || "the exchange") + ". Budget: " + inr(event.budgetMin) + " to " + inr(event.budgetMax) + ".", "Gift deadline"]].map(([text, label]) =>
              <Button key={label} disabled={act.isPending} onClick={() => announce(text)}>{label}</Button>)}
          </div>
          <Field as="textarea" rows={3} maxLength={500} label="Custom announcement" value={note} onChange={(e) => setNote(e.target.value)} />
          <div><Button variant="primary" disabled={!note.trim() || act.isPending} onClick={() => run({ action: "announce", text: note.trim() }, () => setNote(""))}>Post announcement</Button></div>
          <p className="jm-muted text-sm">Announcements appear on every participant&apos;s Secret Santa page.</p>
        </div>}

        {tab === "settings" && <div className="grid gap-4">
          <SettingsForm key={event.updatedAt} event={event} act={act} />
          <div><Button disabled={deleting} onClick={() => setConfirm({ kind: "cancel" })}><Trash2 aria-hidden="true" /> Cancel event</Button></div>
        </div>}
      </Card>

      {confirm && <Modal title={{ draw: "Draw names?", redraw: "Redraw names?", cancel: "Cancel this event?", remove: "Remove and clear the draw?" }[confirm.kind]} onClose={() => setConfirm(null)}>
        <p className="my-3 jm-muted">{{
          draw: "This assigns a Secret Santa to all " + event.participants.length + " participants. Make sure the list is final.",
          redraw: "This replaces every assignment. Participants who already saw theirs will see a new one.",
          cancel: "The event and all its assignments will be deleted for everyone.",
          remove: "Removing " + confirm.p?.name + " clears every assignment. You will need to draw again.",
        }[confirm.kind]}</p>
        <div className="jm-santa-actions">
          <Button onClick={() => setConfirm(null)}>Keep as is</Button>
          <Button variant="primary" onClick={confirmed}>Confirm</Button>
        </div>
      </Modal>}
    </div>
  );
}
