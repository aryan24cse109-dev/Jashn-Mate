"use client";

import { useState } from "react";
import { useEventAccess, useEvents } from "@/hooks/useEvents";
import { useWorkspaceMutation, useWorkspaceQuery } from "@/hooks/useWorkspace";
import { workspaceRequest } from "@/services/workspace";
import { formatTimestamp } from "@/lib/dashboard-dates";
import Card from "@/components/ui/Card";
import Modal from "@/components/ui/Modal";
import Button from "@/components/ui/Button";
import Field from "@/components/workspace/Field";
import { EventAccessNotice, EventError } from "@/components/events/EventStates";
import Notifications from "./Notifications";

const types = { event: "Event", gift: "Gift", departure: "Departure" };
const initial = { enabled: true, preset: "day", customDate: null, customTime: null, dailyTime: "09:00", email: false };

function ReminderEditor({ record, events, emailAvailable, onClose, reload }) {
  const [eventId, setEventId] = useState(record?.eventId ?? events[0]?.id ?? "");
  const [settings, setSettings] = useState(() => Object.fromEntries(Object.entries(initial)
    .map(([key, value]) => [key, record?.[key] ?? value])));
  const [deleting, setDeleting] = useState(false);
  const event = events.find(({ id }) => id === eventId);
  const mutate = useWorkspaceMutation(({ method, body }) => workspaceRequest(record ? "/reminders/" + encodeURIComponent(record.id) : "/reminders", {
    method, body, ...(method === "DELETE" && { headers: { "If-Match": String(record.version) } }),
  }), [["reminders"], ["notifications"]]);
  const update = (key, value) => setSettings((current) => ({ ...current, [key]: value }));

  return <Modal title={record ? "Edit " + types[record.type].toLowerCase() + " reminder" : "Add event reminder"}
    onClose={() => { if (!mutate.isPending) onClose(); }}>
    <form className="mt-3 grid gap-3" onSubmit={(e) => {
      e.preventDefault();
      mutate.mutate({ method: record ? "PATCH" : "POST",
        body: { settings, ...(record ? { version: record.version } : { eventId }) } }, { onSuccess: onClose });
    }}>
      <fieldset disabled={mutate.isPending} className="grid gap-3">
        {record?.festivalKey ? <p>Seasonal celebration · {record.festivalKey.split("#").slice(1).join(" · ")}</p> : <Field label="Event" as="select" disabled={Boolean(record)} value={eventId} onChange={(e) => setEventId(e.target.value)}>
          {events.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Field>}
        <p className="jm-muted">Timing uses the event’s time zone{event?.timeZone && " (" + event.timeZone + ")"}.</p>
        {(!record || record.type === "event") && <>
          <Field as="select" label="Notify me" value={settings.preset} onChange={(e) => update("preset", e.target.value)}>
            <option value="week">Seven days before</option><option value="two-days">Two days before</option>
            <option value="day">One day before</option><option value="event-day">Event day</option><option value="hour">One hour before</option><option value="custom">Custom date and time</option>
          </Field>
          {settings.preset === "custom" && <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Reminder date" type="date" required value={settings.customDate ?? ""} onChange={(e) => update("customDate", e.target.value || null)} />
            <Field label="Reminder time" type="time" required value={settings.customTime ?? ""} onChange={(e) => update("customTime", e.target.value || null)} />
          </div>}
        </>}
        {record?.type === "gift" && <Field label="Gift reminder time" required type="time" value={settings.dailyTime}
          onChange={(e) => update("dailyTime", e.target.value)} />}
        {record?.type === "departure" && <p className="jm-muted">Uses the departure lead time in your reminder preferences.</p>}
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={settings.enabled}
          onChange={(e) => update("enabled", e.target.checked)} /> Enable reminder</label>
        {(emailAvailable || settings.email) && <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={settings.email}
          onChange={(e) => update("email", e.target.checked)} /> Also send to my verified account email</label>}
        <EventError error={mutate.error} reload={mutate.error?.status === 409 ? reload : undefined} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={!eventId && !record?.festivalKey}>Save reminder</Button>
          {record && !deleting && <Button onClick={() => setDeleting(true)}>Delete reminder</Button>}
          {deleting && <Button onClick={() => mutate.mutate({ method: "DELETE" }, { onSuccess: onClose })}>Confirm deletion</Button>}
        </div>
      </fieldset>
    </form>
  </Modal>;
}

function ReminderPreferences({ initial, onSaved }) {
  const [values, setValues] = useState(initial);
  const save = useWorkspaceMutation((body) => workspaceRequest("/me/preferences", { method: "PATCH", body }),
    [["preferences"], ["reminders"], ["notifications"]]);
  const change = (key, value) => setValues((current) => ({ ...current, [key]: value }));
  const flags = [
    ["eventReminders", "Enable event reminders"], ["dayBefore", "One day before events"], ["eventDay", "On the day of events"],
    ["giftReminders", "Enable gift planning and purchase reminders"],
    ["arrivalNotifications", "Notify when I reach the destination"],
    ["departureReminders", "Enable next-event departure reminders"],
    ["browserAlerts", "Browser alerts while Jashn-Mate is open"],
  ];
  return <form className="grid gap-3" onSubmit={(event) => {
    event.preventDefault();
    const { version, ...preferences } = values;
    save.mutate({ version, preferences }, { onSuccess: (record) => { setValues(record); onSaved(); } });
  }}>
    <fieldset className="grid gap-3 sm:grid-cols-2" disabled={save.isPending}>
      {flags.map(([name, label]) => <label className="flex items-center gap-2" key={name}>
        <input type="checkbox" checked={values[name] ?? (["eventReminders", "arrivalNotifications"].includes(name))} onChange={async (event) => {
          const checked = event.target.checked;
          if (name === "browserAlerts" && checked && typeof Notification !== "undefined" && Notification.permission === "default") {
            await Notification.requestPermission();
          }
          change(name, checked);
        }} />{label}
      </label>)}
      <Field label="Gift reminders every (days)" type="number" min="1" max="7" required value={values.giftFrequencyDays ?? 1}
        onChange={(event) => change("giftFrequencyDays", Number(event.target.value))} />
      <Field label="Notify before departure (minutes)" type="number" min="1" max="180" required value={values.departureMinutes}
        onChange={(event) => change("departureMinutes", Number(event.target.value))} />
    </fieldset>
    <p className="jm-muted">In-app notifications are available. Enable email on individual reminders when verified delivery is available.</p>
    <EventError error={save.error} />
    {save.isSuccess && <p role="status">Preferences saved. Upcoming schedules will refresh.</p>}
    <div><Button type="submit" variant="primary" disabled={save.isPending}>Save reminder preferences</Button></div>
  </form>;
}

export default function RemindersPage() {
  const access = useEventAccess();
  const events = useEvents();
  const list = useWorkspaceQuery(["reminders"], "/reminders", { refetchInterval: 30_000 });
  const preferences = useWorkspaceQuery(["preferences"], access.connected ? "/me" : null);
  const [editing, setEditing] = useState(null);
  const available = (events.data ?? []).filter(({ status }) => status === "planned");
  const items = (list.data?.items ?? []).slice().sort((a, b) => (a.scheduledFor || "z").localeCompare(b.scheduledFor || "z"));
  const demo = useWorkspaceMutation(() => workspaceRequest("/reminders/demo-tick", { method: "POST" }), [["reminders"], ["notifications"]]);

  return <div className="grid gap-5">
    <h1 className="text-2xl font-semibold">Reminders and notifications</h1>
    {!access.ready ? <EventAccessNotice {...access} /> : <>
      {access.connected && <Card className="jm-panel">
        <h2 id="reminder-preferences" className="mb-3 scroll-mt-24 font-semibold">Reminder preferences</h2>
        {preferences.isLoading && <p role="status">Loading reminder preferences…</p>}
        <EventError error={preferences.error} reload={() => preferences.refetch()} />
        {preferences.data && <ReminderPreferences initial={preferences.data} onSaved={() => list.refetch()} />}
      </Card>}
      <Card className="jm-panel">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Reminder schedules</h2>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!available.length} onClick={() => setEditing({})}>Add event reminder</Button>
            {access.local && <Button disabled={demo.isPending} onClick={() => demo.mutate()}>Run due reminders (demo)</Button>}
          </div>
        </div>
        {access.local && <p className="jm-data-notice">Development demo · In-app delivery runs on demand. Emails are unavailable.</p>}
        {list.isLoading && <p role="status">Loading schedules…</p>}
        <EventError error={events.error ?? list.error ?? demo.error} reload={() => { events.refetch(); list.refetch(); }} />
        {list.isSuccess && !items.length && <p>No reminders yet.</p>}
        <ul className="divide-y divide-[var(--jm-line)]">
          {items.map((row) => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div><strong>{types[row.type]} · {events.data?.find(({ id }) => id === row.eventId)?.name ?? (row.festivalKey ? row.festivalKey.split("#").slice(1).join(" · ") : "Event") }</strong>
              <p className="jm-muted">{row.scheduledFor ? formatTimestamp(row.scheduledFor)
                : row.enabled ? "No upcoming delivery" : "Disabled"}</p></div>
            <Button onClick={() => setEditing({ record: row })}>Edit reminder</Button>
          </li>)}
        </ul>
      </Card>
      <Card className="jm-panel"><h2 className="mb-3 font-semibold">Notifications</h2><Notifications /></Card>
    </>}
    {editing && <ReminderEditor record={editing.record} events={events.data ?? []} emailAvailable={list.data?.emailAvailable}
      onClose={() => setEditing(null)} reload={() => { setEditing(null); list.refetch(); }} />}
  </div>;
}
