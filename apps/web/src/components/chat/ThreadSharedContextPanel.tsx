import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  PROJECT_MEMORY_NOTE_MAX_CHARS,
  THREAD_FOLLOW_MAX,
  type EnvironmentId,
  type ProjectId,
  type ProjectMemoryNote,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  NetworkIcon,
  NotebookTextIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { useVisibleThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "./threadDetailsPanelStyles";

/** The follow list shows the project's most recent threads; older ones are reached by `@thread`. */
const FOLLOW_CANDIDATES_SHOWN = 12;

export const projectMemoryKeyFromTitle = (title: string, taken: ReadonlySet<string>) => {
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "note";
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix++;
  return `${base}-${suffix}`;
};

type NoteDraft =
  | { readonly kind: "new" }
  | { readonly kind: "edit"; readonly note: ProjectMemoryNote };

/** Project memory every agent in the project sees, and the threads this one follows. */
export function ThreadSharedContextPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useAtomValue(
    serverEnvironment.setThreadContextSharing.permissionAtom(props.environmentId),
  );
  const memoryQuery = useEnvironmentQuery(
    serverEnvironment.projectMemoryLive({
      environmentId: props.environmentId,
      input: { projectId: props.projectId },
    }),
    m,
  );
  const sharingQuery = useEnvironmentQuery(
    serverEnvironment.threadContextSharingLive({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    }),
    m,
  );
  const setSharing = useAtomCommand(serverEnvironment.setThreadContextSharing, {
    label: "thread shared context",
  });
  const setNote = useAtomCommand(serverEnvironment.setProjectMemoryNote, {
    label: "project memory note",
  });
  const [draft, setDraft] = useState<NoteDraft | null>(null);
  const threads = useVisibleThreadShells();

  const notes = memoryQuery.data?.notes ?? [];
  const sharing = sharingQuery.data ?? {
    threadId: props.threadId,
    projectMemory: true,
    followThreadIds: [],
    projectChat: false,
  };
  const followed = new Set<string>(sharing.followThreadIds);
  const siblings = threads.filter(
    (thread) =>
      thread.environmentId === props.environmentId &&
      thread.projectId === props.projectId &&
      thread.id !== props.threadId,
  );
  const candidates = [
    ...siblings.filter((thread) => followed.has(thread.id)),
    ...siblings.filter((thread) => !followed.has(thread.id)),
  ].slice(0, Math.max(FOLLOW_CANDIDATES_SHOWN, followed.size));

  const report = (title: string, error: unknown) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: thrownErrorMessage(error, m) ?? String(error),
      }),
    );

  const updateSharing = async (input: {
    readonly projectMemory?: boolean;
    readonly followThreadIds?: ReadonlyArray<ThreadId>;
    readonly projectChat?: boolean;
  }) => {
    const result = await setSharing({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, ...input },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      report(gt`Could not update shared context`, squashAtomCommandFailure(result));
    }
  };

  const togglePinned = async (note: ProjectMemoryNote) => {
    const result = await setNote({
      environmentId: props.environmentId,
      input: { projectId: props.projectId, key: note.key, text: note.text, pinned: !note.pinned },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      report(gt`Could not update project memory`, squashAtomCommandFailure(result));
    }
  };

  const toggleFollow = (threadId: ThreadId, follow: boolean) =>
    updateSharing({
      followThreadIds: follow
        ? [...sharing.followThreadIds, threadId]
        : sharing.followThreadIds.filter((id) => id !== threadId),
    });

  const error = memoryQuery.error ?? sharingQuery.error;

  return (
    <ThreadDetailsSection
      headingId="thread-details-shared-context-heading"
      title={gt`Shared context`}
      data-thread-shared-context-panel
      actions={
        <SharedTooltipTrigger
          render={
            <ThreadDetailsControl
              size="icon-xs"
              variant="ghost"
              part="icon"
              aria-label={gt`Add project memory note`}
              disabled={!canOperate}
              onClick={() => setDraft({ kind: "new" })}
            >
              <PlusIcon className="size-3.5" />
            </ThreadDetailsControl>
          }
          label={<T>Add project memory note</T>}
        />
      }
    >
      <div>
        <div
          className={cn(
            "flex items-center gap-2 rounded-lg py-1.5",
            THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
          )}
        >
          <NetworkIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <div className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-foreground/80">
              <T>Project chat</T>
            </span>
            <p className="truncate text-2xs text-muted-foreground">
              <T>Starts and tracks this project's threads for you</T>
            </p>
          </div>
          <Switch
            checked={sharing.projectChat}
            disabled={!canOperate}
            aria-label={gt`Make this thread the project chat`}
            onCheckedChange={(projectChat) => void updateSharing({ projectChat })}
          />
        </div>
        <div
          className={cn(
            "flex items-center gap-2 rounded-lg py-1.5",
            THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
          )}
        >
          <NotebookTextIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <div className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-foreground/80">
              <T>Project memory</T>
            </span>
            <p className="truncate text-2xs text-muted-foreground">
              <T>Sent to this thread's agent on every turn</T>
            </p>
          </div>
          <Switch
            checked={sharing.projectMemory}
            disabled={!canOperate}
            aria-label={gt`Send project memory to this thread`}
            onCheckedChange={(projectMemory) => void updateSharing({ projectMemory })}
          />
        </div>
        <ul className="m-0 max-h-[11rem] list-none overflow-y-auto p-0">
          {notes.map((note) => (
            <li
              key={note.key}
              className={cn(
                "flex items-center gap-1 rounded-lg py-1 ps-6",
                THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
              )}
            >
              <div className="min-w-0 flex-1">
                <span
                  className="block truncate text-sm text-foreground/80"
                  dir={textDirection(note.title)}
                >
                  {note.title}
                </span>
                <p className="truncate text-2xs text-muted-foreground">
                  {note.pinned ? <T>Always shown to agents</T> : <T>Read by agents on demand</T>}
                  {note.updatedBy === "user" ? null : (
                    <>
                      {" · "}
                      <T>written by an agent</T>
                    </>
                  )}
                </p>
              </div>
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                aria-label={
                  note.pinned
                    ? gt`Unpin ${{ title: note.title }}`
                    : gt`Pin ${{ title: note.title }}`
                }
                disabled={!canOperate}
                onClick={() => void togglePinned(note)}
              >
                {note.pinned ? (
                  <PinIcon className="size-3.5" />
                ) : (
                  <PinOffIcon className="size-3.5" />
                )}
              </ThreadDetailsControl>
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                aria-label={gt`Edit ${{ title: note.title }}`}
                disabled={!canOperate}
                onClick={() => setDraft({ kind: "edit", note })}
              >
                <PencilIcon className="size-3.5" />
              </ThreadDetailsControl>
            </li>
          ))}
        </ul>
        {candidates.length > 0 ? (
          <>
            <p className="px-2.5 pt-2 pb-1 text-2xs font-medium text-muted-foreground select-none">
              <T>Follow other threads in this project</T>
            </p>
            <ul className="m-0 max-h-[11rem] list-none overflow-y-auto p-0">
              {candidates.map((thread) => {
                const follows = followed.has(thread.id);
                return (
                  <li
                    key={thread.id}
                    className={cn(
                      "flex items-center gap-2 rounded-lg py-1",
                      THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                    )}
                  >
                    <span
                      className="min-w-0 flex-1 truncate text-sm text-foreground/80"
                      dir={textDirection(thread.title)}
                    >
                      {thread.title}
                    </span>
                    <Switch
                      checked={follows}
                      disabled={!canOperate || (!follows && followed.size >= THREAD_FOLLOW_MAX)}
                      aria-label={
                        follows
                          ? gt`Stop following ${{ title: thread.title }}`
                          : gt`Follow ${{ title: thread.title }}`
                      }
                      onCheckedChange={(follow) => void toggleFollow(thread.id, follow)}
                    />
                  </li>
                );
              })}
            </ul>
          </>
        ) : null}
        {error !== null ? (
          <p className="px-2.5 py-1.5 text-2xs text-destructive">
            <T>
              Could not load shared context: <Var>{error}</Var>
            </T>
          </p>
        ) : null}
      </div>
      <Dialog open={draft !== null} onOpenChange={(open) => (open ? undefined : setDraft(null))}>
        <DialogPopup className="max-w-xl">
          {draft === null ? null : (
            <ProjectMemoryNoteForm
              key={draft.kind === "edit" ? draft.note.key : "new"}
              environmentId={props.environmentId}
              projectId={props.projectId}
              draft={draft}
              takenKeys={new Set(notes.map((note) => note.key))}
              onClose={() => setDraft(null)}
            />
          )}
        </DialogPopup>
      </Dialog>
    </ThreadDetailsSection>
  );
}

function ProjectMemoryNoteForm(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly draft: NoteDraft;
  readonly takenKeys: ReadonlySet<string>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const existing = props.draft.kind === "edit" ? props.draft.note : null;
  const [title, setTitle] = useState(existing?.title ?? "");
  const [text, setText] = useState(existing?.text ?? "");
  const [pinned, setPinned] = useState(existing?.pinned ?? true);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const setNote = useAtomCommand(serverEnvironment.setProjectMemoryNote, {
    label: "project memory note save",
  });
  const deleteNote = useAtomCommand(serverEnvironment.deleteProjectMemoryNote, {
    label: "project memory note delete",
  });

  const finish = (result: Awaited<ReturnType<typeof setNote>>) => {
    setSaving(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      setFailure(thrownErrorMessage(error, m) ?? String(error));
      return;
    }
    props.onClose();
  };

  const save = async () => {
    const trimmedTitle = title.trim();
    if (trimmedTitle === "" || text.trim() === "" || saving) return;
    setSaving(true);
    setFailure(null);
    finish(
      await setNote({
        environmentId: props.environmentId,
        input: {
          projectId: props.projectId,
          key: existing?.key ?? projectMemoryKeyFromTitle(trimmedTitle, props.takenKeys),
          title: trimmedTitle.slice(0, 120),
          text,
          pinned,
        },
      }),
    );
  };

  const remove = async () => {
    if (existing === null || saving) return;
    setSaving(true);
    setFailure(null);
    const result = await deleteNote({
      environmentId: props.environmentId,
      input: { projectId: props.projectId, key: existing.key },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      setFailure(thrownErrorMessage(error, m) ?? String(error));
      return;
    }
    props.onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {existing === null ? <T>New project memory note</T> : <T>Edit project memory note</T>}
        </DialogTitle>
        <DialogDescription>
          <T>
            Every agent in this project can read this note, whichever provider runs it, and agents
            can update it. Use it for instructions, decisions and anything threads should share.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <form
          id={formId}
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="grid gap-1.5 text-sm">
            <span className="font-medium">
              <T>Title</T>
            </span>
            <Input
              value={title}
              maxLength={120}
              placeholder={gt`Project instructions`}
              onChange={(event) => setTitle(event.target.value)}
              autoFocus={existing === null}
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            <span className="font-medium">
              <T>Note</T>
            </span>
            <Textarea
              value={text}
              rows={12}
              maxLength={PROJECT_MEMORY_NOTE_MAX_CHARS}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={pinned} onCheckedChange={(checked) => setPinned(checked === true)} />
            <span>
              <span className="font-medium">
                <T>Always show to agents</T>
              </span>
              <span className="block text-xs text-muted-foreground">
                <T>
                  Off lists only the title, and an agent reads the note when it needs it. Use that
                  for long reference material.
                </T>
              </span>
            </span>
          </label>
          {failure !== null ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {failure}
            </p>
          ) : null}
        </form>
      </DialogPanel>
      <DialogFooter variant="bare">
        {existing === null ? null : (
          <div className="me-auto">
            <Button variant="destructive-outline" disabled={saving} onClick={() => void remove()}>
              <T>Delete</T>
            </Button>
          </div>
        )}
        <Button variant="outline" onClick={props.onClose}>
          <T>Cancel</T>
        </Button>
        <Button
          type="submit"
          form={formId}
          disabled={saving || title.trim() === "" || text.trim() === ""}
          aria-busy={saving}
        >
          <T>Save</T>
        </Button>
      </DialogFooter>
    </>
  );
}
