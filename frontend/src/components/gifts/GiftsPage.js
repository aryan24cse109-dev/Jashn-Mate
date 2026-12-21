"use client";

import { useRef, useState } from "react";
import { useEvents, useEventAccess } from "@/hooks/useEvents";
import { useWorkspaceMutation, useWorkspaceQuery } from "@/hooks/useWorkspace";
import { workspaceRequest } from "@/services/workspace";
import { formatDate } from "@/lib/dashboard-dates";
import Card from "@/components/ui/Card";
import Modal from "@/components/ui/Modal";
import Button from "@/components/ui/Button";
import Field from "@/components/workspace/Field";
import AssistantAction from "@/components/workspace/AssistantAction";
import { EventAccessNotice, EventError } from "@/components/events/EventStates";

const initial = { name: "", recipient: "", category: "", plannedBudget: null, actualAmount: null, preference: "undecided",
  store: "", deadline: null, reminderEnabled: true, status: "not-decided", notes: "" };
const statuses = { "not-decided": "Not decided", planned: "Planned", purchased: "Purchased", delivered: "Delivered" };
const cost = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const purchased = (gift) => ["purchased", "delivered"].includes(gift.status);
const giftData = (value) => Object.fromEntries(Object.keys(initial).map((key) => [key, value[key] ?? initial[key]]));

function GiftEditor({ event, gift, onClose, reload }) {
  const [draft, setDraft] = useState(() => giftData(gift ?? { ...initial, recipient: event.hostName ?? "" }));
  const [deleting, setDeleting] = useState(false);
  const requestId = useRef(null);
  const [validation, setValidation] = useState("");
  const mutation = useWorkspaceMutation(({ method, body }) => workspaceRequest(
    gift ? "/gifts/" + gift.id : "/gifts", {
      method, body, ...(method === "DELETE" && { headers: { "If-Match": String(gift.version) } }),
    },
  ), [["gifts"], ["reminders"], ["notifications"]]);
  const set = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  function save(e, status = draft.status) {
    e?.preventDefault();
    if (status !== "not-decided" && !draft.name.trim()) {
      setValidation("Enter the gift name before updating its status.");
      return;
    }
    setValidation("");
    requestId.current ??= crypto.randomUUID();
    const target = event.festivalId ? { festivalId: event.festivalId, year: event.year } : { eventId: event.id };
    const body = { gift: { ...draft, status }, ...(gift ? { version: gift.version } : { ...target, requestId: requestId.current }) };
    mutation.mutate({ method: gift ? "PATCH" : "POST", body }, { onSuccess: onClose });
  }

  return <Modal title={gift ? "Edit gift" : "Add gift"} onClose={() => { if (!mutation.isPending) onClose(); }}>
    <p className="my-2 jm-muted">{event.name} · {event.hostName || "Recipient unspecified"}{event.relationship && " · " + event.relationship}</p>
    <div className="mb-3"><AssistantAction kind="gift" target={gift?.id ?? event.id} eventId={event.id} festival={event.festivalId ? event : null} /></div>
    <form className="grid gap-3" onSubmit={save}>
      <fieldset className="grid gap-3" disabled={mutation.isPending}>
        <Field label="Recipient" maxLength={160} value={draft.recipient} onChange={(e) => set("recipient", e.target.value)} />
        <Field label="Selected gift" maxLength={160} value={draft.name} onChange={(e) => set("name", e.target.value)} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Category" maxLength={160} value={draft.category} onChange={(e) => set("category", e.target.value)} />
          <Field label="Store or platform" maxLength={160} value={draft.store} onChange={(e) => set("store", e.target.value)} />
          {[["plannedBudget", "Planned budget"], ["actualAmount", "Actual purchase amount"]].map(([key, label]) => <Field
            key={key} label={label + " (INR)"} type="number" min="0" max="10000000" step="0.01" value={draft[key] ?? ""}
            onChange={(e) => set(key, e.target.value === "" ? null : Number(e.target.value))} />)}
          <Field as="select" label="Shopping preference" value={draft.preference} onChange={(e) => set("preference", e.target.value)}>
            <option value="undecided">Undecided</option><option value="online">Online</option><option value="in-store">In store</option>
          </Field>
          <Field label="Purchase deadline" type="date" value={draft.deadline ?? ""} onChange={(e) => set("deadline", e.target.value || null)} />
          <Field as="select" label="Status" value={draft.status} onChange={(e) => set("status", e.target.value)}>
            {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Field>
        </div>
        <label className="flex gap-2"><input type="checkbox" checked={draft.reminderEnabled}
          onChange={(event) => set("reminderEnabled", event.target.checked)} />Enable purchase reminders</label>
        <Button href="/dashboard/reminders#reminder-preferences">Reminder preferences</Button>
        <Field as="textarea" label="Notes" rows={3} maxLength={3000} value={draft.notes} onChange={(e) => set("notes", e.target.value)} />
        {validation && <p role="alert" className="jm-error">{validation}</p>}
        <EventError error={mutation.error} reload={mutation.error?.status === 409 ? reload : undefined} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary">Save gift</Button>
          {gift && !purchased(gift) && <Button type="submit" onClick={(e) => { if (e.currentTarget.form.reportValidity()) save(e, "purchased"); else e.preventDefault(); }}>Mark purchased</Button>}
          {gift?.status === "purchased" && <Button type="submit" onClick={(e) => { if (e.currentTarget.form.reportValidity()) save(e, "delivered"); else e.preventDefault(); }}>Mark delivered</Button>}
          {gift && !deleting && <Button onClick={() => setDeleting(true)}>Delete gift</Button>}
          {deleting && <Button onClick={() => mutation.mutate({ method: "DELETE" }, { onSuccess: onClose })}>Confirm deletion</Button>}
        </div>
      </fieldset>
    </form>
  </Modal>;
}

export default function GiftsPage({ target }) {
  const access = useEventAccess();
  const events = useEvents();
  const gifts = useWorkspaceQuery(["gifts"], "/gifts");
  const festivals = useWorkspaceQuery(["gift-targets"], access.connected ? "/gifts/targets" : null);
  const [editing, setEditing] = useState(null);
  const records = gifts.data ?? [];
  const visible = [...(events.data ?? []), ...(festivals.data ?? [])].filter(({ id, giftRequired, status }) => (giftRequired && status !== "cancelled")
    || records.some((gift) => (gift.eventId ?? gift.festivalKey) === id));
  const selected = typeof target === "string" ? visible.filter(({ id }) => id === target) : visible;
  const byEvent = (id) => records.filter((gift) => (gift.eventId ?? gift.festivalKey) === id);
  const pending = visible.filter(({ giftRequired, status }) => giftRequired && status === "planned")
    .reduce((count, event) => count + (byEvent(event.id).length ? byEvent(event.id).filter((gift) => !purchased(gift)).length : 1), 0);

  return <div className="grid gap-5">
    <h1 className="text-2xl font-semibold">Gift Planning and Management</h1>
    {target && <div><Button href="/dashboard/gifts">All gifts</Button></div>}
    {!access.ready ? <EventAccessNotice {...access} /> : <>
      {(events.isLoading || gifts.isLoading) && <p role="status">Loading gifts…</p>}
      <EventError error={events.error ?? gifts.error ?? festivals.error} reload={() => { events.refetch(); gifts.refetch(); if (access.connected) festivals.refetch(); }} />
      {events.isSuccess && gifts.isSuccess && <>
        <Card className="jm-panel">
          <h2 className="font-semibold">Gift budget</h2>
          <p>{cost.format(records.reduce((sum, gift) => sum + (gift.plannedBudget ?? 0), 0))} planned · {cost.format(records.reduce((sum, gift) => sum + (gift.actualAmount ?? 0), 0))} spent · {pending} pending</p>
        </Card>
        {!visible.length && <p>No gifts yet. Set a gift requirement in an event plan.</p>}
        {target && !selected.length && !festivals.isLoading && <p>No eligible gift workspace was found for this selection.</p>}
        {selected.map((event) => <Card key={event.id} className="jm-panel">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><h2 className="font-semibold">{event.name}</h2><p className="jm-muted">{formatDate(event.date)} · {event.hostName || "Recipient unspecified"}{event.relationship && " · " + event.relationship}</p></div>
            {event.giftRequired && event.status !== "cancelled" && <div className="flex flex-wrap gap-2">
              <Button onClick={() => setEditing({ event })}>Add gift</Button>
              <AssistantAction kind="gift" target={event.id} eventId={event.id} festival={event.festivalId ? event : null} />
            </div>}
          </div>
          {event.giftRequired && !byEvent(event.id).some((gift) => gift.status !== "not-decided") && <p className="jm-muted mt-2">Required but not planned</p>}
          <ul className="mt-2 divide-y divide-[var(--jm-line)]">
            {byEvent(event.id).map((gift) => <li className="flex flex-wrap items-center justify-between gap-2 py-2" key={gift.id}>
              <div><strong>{gift.name || "Gift undecided"}</strong><p className="jm-muted">{[gift.recipient, gift.category, statuses[gift.status],
                gift.deadline && "Due " + formatDate(gift.deadline)].filter(Boolean).join(" · ")}</p>
                <p className="jm-muted">{[gift.store, gift.preference !== "undecided" && gift.preference,
                  gift.plannedBudget !== null && cost.format(gift.plannedBudget) + " planned",
                  gift.actualAmount !== null && cost.format(gift.actualAmount) + " spent",
                  gift.status === "delivered" ? "Delivery complete" : "Delivery pending"].filter(Boolean).join(" · ")}</p>
                {gift.notes && <p className="jm-muted">{gift.notes}</p>}</div>
              <Button onClick={() => setEditing({ event, gift })}>Edit gift</Button>
            </li>)}
          </ul>
        </Card>)}
      </>}
    </>}
    {editing && <GiftEditor {...editing} onClose={() => setEditing(null)} reload={() => { setEditing(null); gifts.refetch(); }} />}
  </div>;
}
