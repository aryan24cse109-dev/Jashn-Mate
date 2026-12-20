"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useWorkspaceQuery } from "@/hooks/useWorkspace";
import { workspaceRequest } from "@/services/workspace";

// Exchanges are shared, so refresh regularly to pick up what others did on their own devices.
const live = { refetchInterval: 15_000, refetchOnWindowFocus: "always" };

export const useSantaList = () => useWorkspaceQuery(["santa"], "/santa", live);
export const useSantaExchange = (id) => useWorkspaceQuery(["santa", id], id ? "/santa/" + encodeURIComponent(id) : null, live);
export const useSantaPreview = (code) =>
  useWorkspaceQuery(["santa-code", code], code ? "/santa/codes/" + encodeURIComponent(code) : null, { retry: false });

function useSantaMutation(request, onDone) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: (data, variables) => {
      onDone?.(client, data, variables);
      return client.invalidateQueries({ queryKey: ["santa"], exact: true });
    },
  });
}

export const useSantaCreate = () => useSantaMutation(
  (body) => workspaceRequest("/santa", { method: "POST", body }),
  (client, view) => client.setQueryData(["santa", view.id], view));

/** One organiser or participant action, applied and checked by the server. */
export const useSantaAction = (id) => useSantaMutation(
  (body) => workspaceRequest("/santa/" + encodeURIComponent(id), { method: "PATCH", body }),
  (client, view) => client.setQueryData(["santa", id], view));

export const useSantaJoin = (code) => useSantaMutation(
  (body) => workspaceRequest("/santa/codes/" + encodeURIComponent(code) + "/join", { method: "POST", body }),
  (client, result) => { client.invalidateQueries({ queryKey: ["santa", result.id] }); client.invalidateQueries({ queryKey: ["santa-code"] }); });

export const useSantaDelete = () => useSantaMutation(
  (id) => workspaceRequest("/santa/" + encodeURIComponent(id), { method: "DELETE" }),
  (client, _, id) => client.removeQueries({ queryKey: ["santa", id] }));

/** The create wizard keeps extra local fields; send only what the API accepts. */
export function createBody(event, organiserName) {
  return {
    organiserName: (organiserName ?? "").slice(0, 80),
    name: event.name, type: event.type, description: event.description, theme: event.theme,
    dates: { open: event.dates.open, close: event.dates.close, reveal: event.dates.reveal, exchange: event.dates.exchange },
    mode: event.mode, budgetMin: Number(event.budgetMin) || 0, budgetMax: Number(event.budgetMax) || 0,
    giftTheme: event.giftTheme, giftKind: event.giftKind, restrictions: event.restrictions, delivery: event.delivery,
    limit: Number(event.limit) || 20,
    rules: { avoidPrevious: event.rules.avoidPrevious, allowLate: event.rules.allowLate, exclusions: event.rules.exclusions },
    participants: event.participants.map(({ id, name, email }) => ({ id, name, email: email ?? "" })),
  };
}
