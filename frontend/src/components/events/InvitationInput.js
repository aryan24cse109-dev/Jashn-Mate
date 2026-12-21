"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import Image from "next/image";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import { useWorkspaceQuery } from "@/hooks/useWorkspace";
import { cancelExtraction, invitationContentType, readExtraction, startExtraction, uploadInvitation } from "@/services/events.service";
import { EventError } from "./EventStates";
import RecordAudio from "./RecordAudio";

const terminalStatuses = ["succeeded", "failed", "cancelled"];

const fileTypes = {
  audio: {
    formats: ["audio/webm", "audio/ogg", "audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave", "audio/mpeg", "audio/mp4", "audio/x-m4a", "audio/m4a"],
    extensions: [".webm", ".ogg", ".wav", ".mp3", ".mp4", ".m4a"],
    label: "audio file",
    maxMiB: 20,
  },
  image: { formats: ["image/jpeg", "image/png"], extensions: [".jpg", ".jpeg", ".png"], label: "JPG or PNG image", maxMiB: 8 },
  pdf: { formats: ["application/pdf"], extensions: [".pdf"], label: "PDF", maxMiB: 20 },
};

export default function InvitationInput({ access, onApply }) {
  const { ready, apiConfigured, local } = access;
  const limits = useWorkspaceQuery(["extraction-capabilities"], ready ? "/events/extract/capabilities" : null, { retry: false });
  const queryClient = useQueryClient();
  const [method, setMethod] = useState("text");
  const [text, setText] = useState("");
  const [selection, setSelection] = useState(null);
  const [recordingBusy, setRecordingBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState(null);
  const [jobId, setJobId] = useState(null);
  const [uploadId, setUploadId] = useState(null);
  const task = useRef(null);
  const textAttempt = useRef(null);
  const preview = useRef(null);
  const picker = useRef(null);

  useEffect(() => {
    return () => {
      task.current?.abort();
      task.current = null;
      if (preview.current) URL.revokeObjectURL(preview.current);
    };
  }, []);

  const query = useQuery({
    queryKey: ["event-extraction", jobId],
    queryFn: ({ signal }) => readExtraction(jobId, signal),
    enabled: ready && Boolean(jobId),
    refetchInterval: ({ state }) => state.error || terminalStatuses.includes(state.data?.status)
      ? false : state.data?.status === "processing" ? 8000 : 4000,
    staleTime: Infinity,
  });
  const cancel = useMutation({
    mutationFn: async (id) => {
      await queryClient.cancelQueries({ queryKey: ["event-extraction", id], exact: true });
      return cancelExtraction(id);
    },
    onSuccess: (result, id) => queryClient.setQueryData(["event-extraction", id], result),
    onError: (_, id) => queryClient.invalidateQueries({ queryKey: ["event-extraction", id], exact: true }),
  });
  const job = query.data;
  const applied = useRef(null);
  const applyResult = useEffectEvent((result, sourceType) => onApply(result, sourceType));
  useEffect(() => {
    if (job?.status === "succeeded" && applied.current !== job.id) {
      applied.current = job.id;
      applyResult(job.result, job.sourceType);
    }
  }, [job]);
  const running = Boolean(progress || (jobId && !query.isError && !terminalStatuses.includes(job?.status)));
  const { file, previewUrl } = selection ?? {};
  const labels = { text: "Written description", audio: "Audio or voice recording", image: "Image attachment", pdf: "PDF attachment" };
  const imageMaxBytes = limits.data?.imageMaxBytes ?? Math.floor(2.8 * 1024 ** 2);

  function resetExtraction() {
    setError(null);
    cancel.reset();
    setJobId(null);
    setUploadId(null);
  }

  function selectFile(nextFile) {
    if (!nextFile) return;
    const mime = invitationContentType(nextFile);
    const source = Object.keys(fileTypes).find((kind) => fileTypes[kind].formats.includes(mime));
    if (!source) { setError(new Error("Choose a JPG, PNG, PDF or supported audio file.")); return; }
    const max = source === "image" ? imageMaxBytes : fileTypes[source].maxMiB * 1024 ** 2;
    if (!nextFile.size || nextFile.size > max) {
      setError(new Error("Choose a non-empty " + fileTypes[source].label + " up to " + Math.round(max / 1024 ** 2 * 10) / 10 + " MiB."));
      return;
    }
    resetExtraction();
    if (preview.current) URL.revokeObjectURL(preview.current);
    preview.current = source === "pdf" ? null : URL.createObjectURL(nextFile);
    setSelection({ source, file: nextFile, previewUrl: preview.current });
    setMethod(source);
  }

  function removeFile() {
    if (preview.current) URL.revokeObjectURL(preview.current);
    preview.current = null;
    setSelection(null);
    setMethod("text");
    resetExtraction();
  }

  async function extract(submission) {
    submission.preventDefault();
    if (!ready || running || recordingBusy || task.current || (method === "text" ? !text.trim() : !file)) return;
    setError(null);
    cancel.reset();
    setJobId(null);
    const controller = new AbortController();
    task.current = controller;

    try {
      const description = text.trim();
      if (method === "text" && textAttempt.current?.description !== description) {
        textAttempt.current = { description, id: crypto.randomUUID() };
      }
      let input = { sourceType: method, text: description, requestId: textAttempt.current?.id };
      if (method !== "text") {
        setProgress(uploadId ? "Starting extraction…" : "Uploading invitation…");
        const uploaded = uploadId ?? await uploadInvitation(method, file, controller.signal);
        controller.signal.throwIfAborted();
        setUploadId(uploaded);
        input = { sourceType: method, uploadId: uploaded };
      }
      setProgress("Starting extraction…");
      const result = await startExtraction(input, controller.signal);
      controller.signal.throwIfAborted();
      setJobId(result.id);
      textAttempt.current = null;
      setUploadId(null);
    } catch (failure) {
      if (!controller.signal.aborted) {
        if (failure.status && failure.status < 500) setUploadId(null);
        setError(failure);
      }
    } finally {
      if (task.current === controller) {
        task.current = null;
        setProgress("");
      }
    }
  }

  return <Card className="jm-panel">
    <h2 className="text-center text-lg font-semibold">Create from an invitation</h2>
    <p className="mb-4 text-center jm-muted">Describe the event, record your voice, or attach an image, PDF or audio file.</p>
    {!ready && <p className="jm-muted" role="status">{local ? "Invitation extraction requires the connected cloud workspace."
      : apiConfigured ? "Sign in to extract invitation details." : "Invitation extraction is unavailable."}</p>}
    <form onSubmit={extract} className="grid gap-4" onDragOver={(e) => e.preventDefault()} onDrop={(e) => {
      e.preventDefault();
      if (ready && !running && !recordingBusy) selectFile(e.dataTransfer.files[0]);
    }}>
      <label className="grid gap-2 text-sm font-medium">Event description
        <textarea value={text} maxLength={8000} rows={4} disabled={running}
          onChange={(e) => { setText(e.target.value); resetExtraction(); }}
          className="w-full rounded-md border border-[var(--jm-line)] px-3 py-2" />
      </label>
      <div className="flex flex-wrap items-start gap-3">
        <input ref={picker} type="file" hidden accept={Object.values(fileTypes).flatMap(({ formats, extensions }) => [...formats, ...extensions]).join(",")}
          onChange={(e) => { selectFile(e.target.files[0]); e.target.value = ""; }} />
        <Button disabled={!ready || running || recordingBusy} onClick={() => picker.current?.click()}>Attach invitation</Button>
        <RecordAudio onRecording={selectFile} onBusyChange={setRecordingBusy} disabled={!ready || running} />
      </div>
      {selection && <div className="grid gap-2 rounded-md border border-[var(--jm-line)] p-3">
        <p className="break-all">{file.name}</p>
        {selection.source === "image" && <Image src={previewUrl} alt="Invitation preview" unoptimized width={300} height={200} className="max-h-48 w-auto object-contain" />}
        {selection.source === "audio" && <audio controls src={previewUrl} aria-label="Invitation recording" className="max-w-full" />}
        <div><Button disabled={running} onClick={removeFile}>Remove attachment</Button></div>
      </div>}
      {selection && text.trim() && <label className="grid gap-2 text-sm">
        Extract from one source
        <select value={method} disabled={running} onChange={(e) => { setMethod(e.target.value); resetExtraction(); }}
          className="min-h-11 rounded-md border border-[var(--jm-line)] p-2">
          <option value="text">{labels.text}</option>
          <option value={selection.source}>{labels[selection.source]}</option>
        </select>
      </label>}
      <p className="jm-muted" aria-live="polite">Active source · {labels[method]}{selection && text.trim() ? ". The other input stays in the composer." : ""}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" type="submit" disabled={!ready || running || recordingBusy || (method === "text" ? !text.trim() : !file)}>
          {job?.status === "failed" || job?.status === "cancelled" ? "Retry extraction" : "Extract details"}
        </Button>
        {progress && <Button onClick={() => { task.current?.abort(); task.current = null; setProgress(""); }}>Cancel submission</Button>}
        {jobId && running && <Button disabled={cancel.isPending} onClick={() => cancel.mutate(jobId)}>Cancel extraction</Button>}
      </div>
      {running && <p role="status">{progress || "Extracting invitation details…"}</p>}
      <EventError error={error ?? cancel.error ?? query.error} reload={query.isError ? () => query.refetch() : undefined} />
      {job?.status === "failed" && <p role="alert">{job.message || "The invitation could not be read."}</p>}
      {job?.status === "cancelled" && <p role="status">Extraction cancelled.</p>}
      {job?.status === "succeeded" && <p role="status">Invitation details are in the form below. Review them before saving.</p>}
    </form>
  </Card>;
}
