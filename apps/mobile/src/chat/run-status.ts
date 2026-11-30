// What the run status line shows for each Agent Run in a Room, built from
// `agent_run.status_changed` and the Run's runtime presentation events the
// way Web's Dock does.
import type {
  RoomRunStatus,
  RuntimePresentationEventRecord,
} from "../api/types";

/** What a Run is doing when it has not said in its own words. */
export type RunPhase = "working" | "thinking" | "queued";

export interface RunView {
  readonly run: RoomRunStatus;
  /**
   * The short line under the Agent's name, in the Run's own words; when
   * absent the screen words `phase`.
   */
  readonly line: string | undefined;
  /**
   * The tool call the Run is making, shown by its runtime-neutral kind
   * rather than the Runtime's own tool name.
   */
  readonly activity?: RunActivity;
  readonly phase: RunPhase;
  /** The last presentation event ordinal folded into line. */
  readonly appliedOrdinal: string | undefined;
}

export interface RunActivity {
  readonly kind: string;
  /** The Runtime's tool name; it labels only a call of the generic kind. */
  readonly title: string;
}

/** A Run the Agent is still working on: active and not yet replied. */
export function isWorking(run: RoomRunStatus): boolean {
  return run.status === "active" && !run.replied;
}

/** Keeps the newer of two snapshots of one Run; equal ordinals take the incoming one. */
export function mergeRun(
  current: RunView | undefined,
  incoming: RoomRunStatus,
): RunView {
  if (current && incoming.event_ordinal < current.run.event_ordinal)
    return current;
  return {
    run: incoming,
    line: current?.line,
    activity: current?.activity,
    phase: current?.phase ?? "working",
    appliedOrdinal: current?.appliedOrdinal,
  };
}

/** Whether the Run has presentation events the view has not read yet. */
export function needsEvents(view: RunView): boolean {
  if (!isWorking(view.run)) return false;
  const applied =
    view.appliedOrdinal === undefined ? 0 : Number(view.appliedOrdinal);
  return view.run.event_ordinal > applied;
}

export function applyPresentationEvents(
  view: RunView,
  records: readonly RuntimePresentationEventRecord[],
  publishedThrough: string,
): RunView {
  let line = view.line;
  let activity = view.activity;
  let phase = view.phase;
  for (const record of records) {
    const event = record.event;
    switch (event.type) {
      case "status.changed":
        if (event.status === "thinking" || event.status === "queued") {
          phase = event.status;
          line = event.title || undefined;
          activity = undefined;
        } else if (event.status === "working") {
          phase = "working";
          line = undefined;
          activity = undefined;
        }
        break;
      case "activity.started":
        // The contract asks clients to present an activity by kind; its
        // title and details are the Runtime's tool name and raw arguments.
        line = undefined;
        activity = { kind: event.kind, title: event.title };
        break;
      case "plan.updated": {
        const step = event.steps.find(
          (candidate) => candidate.status === "in_progress",
        );
        if (step) {
          line = step.content;
          activity = undefined;
        }
        break;
      }
      default:
        break;
    }
  }
  return {
    ...view,
    line,
    activity,
    phase,
    appliedOrdinal: publishedThrough,
  };
}

/**
 * Whether an Agent's latest Run in the Room ended without finishing, so the
 * chat can say so instead of going quiet. A Run the Human stopped counts:
 * the reply did not come either way.
 */
export function lastRunAborted(
  runs: readonly RoomRunStatus[],
  agentId: string,
): boolean {
  let latest: RoomRunStatus | undefined;
  for (const run of runs) {
    if (run.agent.id !== agentId) continue;
    if (!latest || run.created_at > latest.created_at) latest = run;
  }
  return latest?.status === "aborted";
}
