import {
  actionErrorCopy,
  loadNoRoomRefusalCopy,
} from "@/features/local-models/local-models-copy";
import type { LocalModelsView } from "@/features/local-models/local-models-queries";
import {
  downloadStopped,
  loadCheck,
  modelStatus,
  parseLocalModelRefusalDetails,
  type LoadCheck,
  type ModelEntry,
  type ModelStatus,
} from "@/features/local-models/local-models-rules";
import { TeamHubError } from "@/features/teamhub/teamhub-error";
import type { Translate } from "@/i18n/language";

const piLocalModelReadinessOrder: Partial<Record<ModelStatus, number>> = {
  failed: 3,
  idle: 2,
  loaded: 0,
  loading: 1,
};

/** Readiness rank for ordering Pi model options: loaded -> loading -> idle -> failed. */
export function localModelReadinessRank(
  status: ModelStatus | undefined,
): number {
  if (!status) return 0;
  return piLocalModelReadinessOrder[status] ?? 4;
}

/**
 * Indexes installed local models by their `pi_model` catalog ID, skipping
 * absent, in-progress, and stopped partial downloads and preferring the
 * readiest row if a snapshot ever names the same `pi_model` twice.
 */
export function indexLocalModelsByPiModel(
  view: LocalModelsView | undefined,
): Map<string, ModelEntry> {
  const index = new Map<string, ModelEntry>();
  if (!view?.available) return index;
  for (const item of view.models) {
    const piModel = item.model.pi_model;
    if (!piModel || downloadStopped(item.model)) continue;
    const status = modelStatus(item.model);
    if (
      status === "available" ||
      status === "downloading" ||
      status === "unavailable"
    ) {
      continue;
    }
    const entry: ModelEntry = { ...item, status };
    const previous = index.get(piModel);
    if (
      !previous ||
      localModelReadinessRank(entry.status) <
        localModelReadinessRank(previous.status)
    ) {
      index.set(piModel, entry);
    }
  }
  return index;
}

/** Stable sort putting ready/loaded Pi models ahead of loading, standby, and failed ones. */
export function sortPiModelOptions<T extends { id: string }>(
  models: readonly T[],
  byPiModel: ReadonlyMap<string, ModelEntry>,
): T[] {
  if (models.length <= 1 || byPiModel.size === 0) {
    return [...models];
  }
  return [...models].sort((left, right) => {
    const leftRank = localModelReadinessRank(byPiModel.get(left.id)?.status);
    const rightRank = localModelReadinessRank(byPiModel.get(right.id)?.status);
    return leftRank - rightRank;
  });
}

export type PiLocalModelActionState =
  | { kind: "none" }
  | { entry: ModelEntry; kind: "loading" }
  | {
      check: LoadCheck | null;
      entry: ModelEntry;
      kind: "readonly";
      reason: "offline" | "not_owner";
    }
  | { entry: ModelEntry; kind: "load" }
  | { check: LoadCheck; entry: ModelEntry; kind: "make_room" };

export interface ResolvePiLocalModelActionInput {
  computerOnline: boolean;
  entry: ModelEntry | undefined;
  view: LocalModelsView | undefined;
}

/**
 * Resolves how saving or creating an Agent on a Pi local model should behave
 * given the latest library snapshot, Computer connectivity, and ownership.
 */
export function resolvePiLocalModelActionState({
  computerOnline,
  entry,
  view,
}: ResolvePiLocalModelActionInput): PiLocalModelActionState {
  if (!entry || !view?.available || entry.status === "loaded") {
    return { kind: "none" };
  }
  if (entry.status === "loading") {
    return { entry, kind: "loading" };
  }
  if (entry.status !== "idle" && entry.status !== "failed") {
    return { kind: "none" };
  }
  const check = loadCheck(view, entry.model);
  if (!computerOnline || view.computer.status === "offline") {
    return { check, entry, kind: "readonly", reason: "offline" };
  }
  if (!view.viewer_is_owner) {
    return { check, entry, kind: "readonly", reason: "not_owner" };
  }
  if (check) {
    return { check, entry, kind: "make_room" };
  }
  return { entry, kind: "load" };
}

/** Formats a refused local-model load or memory-recheck error for display. */
export function formatLocalModelActionError(
  error: unknown,
  t: Translate,
): string {
  if (error instanceof TeamHubError) {
    if (error.code === "LOCAL_MODEL_NO_ROOM") {
      return loadNoRoomRefusalCopy(
        parseLocalModelRefusalDetails(error.details),
        t,
      );
    }
    return actionErrorCopy(error.code, t);
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return actionErrorCopy(undefined, t);
}
