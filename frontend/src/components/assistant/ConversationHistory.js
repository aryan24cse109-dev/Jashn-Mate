"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import { useWorkspaceMutation, useWorkspaceQuery } from "@/hooks/useWorkspace";
import { workspaceRequest } from "@/services/workspace";
import { EventError } from "@/components/events/EventStates";

export default function ConversationHistory({ active, onDeleted }) {
  const router = useRouter();
  const [pages, setPages] = useState([]);
  const [deleting, setDeleting] = useState("");
  const after = pages.at(-1);
  const query = useWorkspaceQuery(["assistant-history", after], "/assistant/sessions?limit=12"
    + (after ? "&after=" + encodeURIComponent(after) : ""));
  const remove = useWorkspaceMutation((id) => workspaceRequest("/assistant/sessions/" + encodeURIComponent(id), {
    method: "DELETE",
  }), [["assistant-history"], ["assistant-session"]]);

  return <Card className="jm-panel">
    <h2 className="mb-2 text-lg font-semibold">Saved conversations</h2>
    {query.isLoading && <p role="status">Loading conversations…</p>}
    <EventError error={query.error ?? remove.error} reload={query.isError ? () => query.refetch() : undefined} />
    {query.isSuccess && !query.data.items.length && <p className="jm-muted">No conversations on this page.</p>}
    <ul className="divide-y divide-[var(--jm-line)]">
      {(query.data?.items ?? []).map(({ id, target, title }) => <li key={id} className="flex flex-wrap items-center justify-between gap-2 py-2">
        <p className="min-w-0 break-words">{title}</p>
        <div className="flex gap-2">
          <Button href={"/dashboard/assistant?" + new URLSearchParams({ ...target, session: id })}>Open</Button>
          {deleting === id ? <>
            <Button disabled={remove.isPending} onClick={() => remove.mutate(id, {
              onSuccess: () => {
                setDeleting("");
                if (active === id) { onDeleted(); router.replace("/dashboard/assistant"); }
              },
            })}>Confirm delete</Button>
            <Button disabled={remove.isPending} onClick={() => { remove.reset(); setDeleting(""); }}>Cancel</Button>
          </> : <Button disabled={remove.isPending} onClick={() => setDeleting(id)}>Delete</Button>}
        </div>
      </li>)}
    </ul>
    <div className="flex gap-2">
      {pages.length > 0 && <Button disabled={query.isLoading} onClick={() => setPages((current) => current.slice(0, -1))}>Previous page</Button>}
      {query.data?.next && <Button onClick={() => setPages((current) => [...current, query.data.next])}>Next page</Button>}
    </div>
  </Card>;
}
