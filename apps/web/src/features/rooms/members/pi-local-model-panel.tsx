import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Spinner } from "@/components/ui/spinner";
import { modelErrorCopy } from "@/features/local-models/local-models-copy";
import { localModelsMessages as lm } from "@/features/local-models/local-models.messages";
import type { LocalModelsView } from "@/features/local-models/local-models-queries";
import {
  formatGigabytes,
  joinList,
  makesRoom,
  placeName,
  poolLabel,
  poolOtherBytes,
  poolUnaccountedBytes,
  type LoadCheck,
  type ModelEntry,
} from "@/features/local-models/local-models-rules";
import { sourceCheckClassName } from "@/features/settings/provider-selection-picker";
import { useT } from "@/i18n/use-translation";
import { cn } from "@/lib/cn";

import { agentRuntimeMessages as arm } from "./agent-runtime.messages";
import type { PiLocalModelActionState } from "./pi-local-model-readiness";
import { StatusDot, type StatusTone } from "./runtime-setting-rows";

/** Readiness dot and localized status label shown beside a Pi local model option. */
export function LocalModelOptionStatus({ entry }: { entry: ModelEntry }) {
  const t = useT();
  const tone: StatusTone =
    entry.status === "loaded"
      ? "ok"
      : entry.status === "loading"
        ? "info"
        : entry.status === "failed"
          ? "danger"
          : "off";
  const label =
    entry.status === "loaded"
      ? t(lm.statusLoaded)
      : entry.status === "loading"
        ? t(
            entry.model.concurrency_probing
              ? lm.statusProbingConcurrency
              : lm.statusLoading,
          )
        : entry.status === "failed"
          ? t(lm.statusFailed)
          : t(lm.statusIdle);
  return (
    <>
      <StatusDot tone={tone} />
      <span>{label}</span>
    </>
  );
}

export interface PiLocalModelStatusPanelProps {
  actionError?: string;
  actionState: PiLocalModelActionState;
  computerName: string;
  currentAgentManagementId?: string;
  currentModel?: string;
  disabled?: boolean;
  modelsLink: (text: string) => ReactNode;
  onRecheck?: () => void;
  onToggleUnload?: (modelId: string, checked: boolean) => void;
  recheckError?: string;
  rechecking?: boolean;
  selectedUnloadIds?: readonly string[];
  view?: LocalModelsView;
}

/**
 * Displays local model readiness feedback and, when memory is tight, an inline
 * Make room selector so users explicitly choose which loaded models to unload
 * before switching or creating an Agent.
 */
export function PiLocalModelStatusPanel({
  actionError,
  actionState,
  computerName,
  currentAgentManagementId,
  currentModel,
  disabled = false,
  modelsLink,
  onRecheck,
  onToggleUnload,
  recheckError,
  rechecking = false,
  selectedUnloadIds = [],
  view,
}: PiLocalModelStatusPanelProps) {
  const t = useT();
  if (actionState.kind === "none" && !actionError && !recheckError) {
    return null;
  }

  return (
    <div className="space-y-2.5">
      {actionState.kind === "loading" ? (
        <div
          className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm text-app-body"
          role="status"
        >
          <span className="mt-0.5 shrink-0">
            <Spinner size={14} />
          </span>
          <span>
            {t(arm.localModelLoadingNotice, {
              computer: computerName,
              name: actionState.entry.model.name,
            })}
          </span>
        </div>
      ) : null}

      {actionState.kind === "readonly" ? (
        <div
          className="rounded-lg border border-border bg-muted/40 p-3 text-sm text-muted-foreground"
          role="status"
        >
          {t(
            actionState.reason === "offline"
              ? arm.localModelOfflineNotice
              : arm.localModelReadOnlyNotice,
            {
              computer: computerName,
              name: actionState.entry.model.name,
            },
          )}
        </div>
      ) : null}

      {actionState.kind === "load" ? (
        actionState.entry.status === "failed" ? (
          <FormFeedback tone="warning">
            {actionState.entry.model.error
              ? t(arm.localModelFailedWithReason, {
                  computer: computerName,
                  name: actionState.entry.model.name,
                  reason: modelErrorCopy(actionState.entry.model.error, t),
                })
              : t(arm.localModelFailedNotice, {
                  computer: computerName,
                  name: actionState.entry.model.name,
                })}
          </FormFeedback>
        ) : (
          <div
            className="rounded-lg border border-border bg-muted/40 p-3 text-sm text-app-body"
            role="status"
          >
            {t(arm.localModelStandbyNotice, {
              computer: computerName,
              name: actionState.entry.model.name,
            })}
          </div>
        )
      ) : null}

      {actionState.kind === "make_room" && view ? (
        <InlineMakeRoomPanel
          check={actionState.check}
          currentAgentManagementId={currentAgentManagementId}
          currentModel={currentModel}
          disabled={disabled}
          entry={actionState.entry}
          modelsLink={modelsLink}
          onRecheck={onRecheck}
          onToggleUnload={onToggleUnload}
          rechecking={rechecking}
          selectedUnloadIds={selectedUnloadIds}
          view={view}
        />
      ) : null}

      {recheckError ? (
        <FormFeedback tone="danger">{recheckError}</FormFeedback>
      ) : null}
      {actionError ? (
        <FormFeedback tone="danger">{actionError}</FormFeedback>
      ) : null}
    </div>
  );
}

function InlineMakeRoomPanel({
  check,
  currentAgentManagementId,
  currentModel,
  disabled,
  entry,
  modelsLink,
  onRecheck,
  onToggleUnload,
  rechecking,
  selectedUnloadIds,
  view,
}: {
  check: LoadCheck;
  currentAgentManagementId?: string;
  currentModel?: string;
  disabled: boolean;
  entry: ModelEntry;
  modelsLink: (text: string) => ReactNode;
  onRecheck?: () => void;
  onToggleUnload?: (modelId: string, checked: boolean) => void;
  rechecking: boolean;
  selectedUnloadIds: readonly string[];
  view: LocalModelsView;
}) {
  const t = useT();
  const loadedIds = new Set(check.loaded.map((item) => item.model.id));
  const effectiveSelected = selectedUnloadIds.filter((id) => loadedIds.has(id));
  const chosen = new Set(effectiveSelected);
  const enough = makesRoom(check, chosen);
  const reachable = makesRoom(check, loadedIds);
  const tooBig = check.needBytes > check.pool.total_bytes;
  const pool = poolLabel(view, check.pool, t);
  const place = placeName(view, check.pool.id, t);
  const otherBytes = poolOtherBytes(check.pool);
  const unaccountedBytes = poolUnaccountedBytes(check.pool);
  const unifiedFitsHardware =
    check.pool.kind === "unified" &&
    (view.computer.host?.ram_total_bytes ?? 0) >= check.needBytes;
  const inUse = [
    ...(otherBytes
      ? [{ bytes: otherBytes, id: "other-apps", name: t(lm.otherApps) }]
      : []),
    ...(unaccountedBytes
      ? [
          {
            bytes: unaccountedBytes,
            id: "system-engine",
            name: t(lm.systemAndEngine),
          },
        ]
      : []),
    ...check.kept,
  ];
  const chosenLoaded = check.loaded.filter((item) => chosen.has(item.model.id));
  const selectedFreedBytes = chosenLoaded.reduce(
    (sum, item) => sum + item.model.memory_bytes,
    0,
  );
  const remainingShortfallBytes = Math.max(
    0,
    check.needBytes - (check.freeBytes + selectedFreedBytes),
  );
  const switchingAway =
    Boolean(currentAgentManagementId) && currentModel !== entry.model.pi_model;
  const affectedNames = [
    ...new Set(
      chosenLoaded.flatMap((item) =>
        item.used_by
          .filter(
            (user) =>
              !(switchingAway && user.agent_id === currentAgentManagementId),
          )
          .map((user) => user.name),
      ),
    ),
  ];

  return (
    <div className="space-y-2.5 rounded-lg border border-border bg-muted/25 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-foreground">
          {t(lm.makeRoomTitle)}
        </p>
        {!tooBig && onRecheck ? (
          <Button
            disabled={disabled}
            loading={rechecking}
            onClick={onRecheck}
            size="compact"
            type="button"
          >
            {t(lm.recheckMemory)}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {t(lm.makeRoomDescription, {
          free: formatGigabytes(check.freeBytes, t),
          name: entry.model.name,
          need: formatGigabytes(check.needBytes, t),
          pool,
        })}
      </p>

      {check.loaded.length > 0 ? (
        <fieldset className="grid gap-1.5" disabled={disabled}>
          <legend className="mb-1 text-xs font-medium text-muted-foreground">
            {t(lm.unloadTheseLegend)}
          </legend>
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            {check.loaded.map((item) => {
              const userNames = item.used_by.map((user) => user.name);
              return (
                <label
                  className={cn(
                    "flex min-h-10 cursor-pointer items-center gap-2.5 px-3 py-1.5 text-sm transition-colors duration-150 motion-reduce:transition-none",
                    chosen.has(item.model.id)
                      ? "bg-app-selected text-app-ink"
                      : "text-app-body hover:bg-app-hover",
                  )}
                  key={item.model.id}
                >
                  <input
                    checked={chosen.has(item.model.id)}
                    className={sourceCheckClassName}
                    onChange={(event) =>
                      onToggleUnload?.(item.model.id, event.target.checked)
                    }
                    type="checkbox"
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {item.model.name}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {userNames.length
                      ? t(lm.usedByNames, { names: joinList(userNames, t) })
                      : t(lm.notUsed)}
                  </span>
                  <span className="w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                    {formatGigabytes(item.model.memory_bytes, t)}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : null}

      {tooBig ? (
        <FormFeedback tone="danger">
          {t(lm.tooBig, {
            name: entry.model.name,
            pool,
            total: formatGigabytes(check.pool.total_bytes, t),
          })}
        </FormFeedback>
      ) : reachable ? null : (
        <>
          {inUse.length > 0 ? (
            <ul
              aria-label={t(lm.alsoUsingMemory)}
              className="overflow-hidden rounded-lg border border-border bg-muted/40"
            >
              {inUse.map((holder) => (
                <li
                  className="flex min-h-8 items-center gap-2 px-3 py-1 text-xs text-app-body"
                  key={holder.id}
                >
                  <span className="min-w-0 flex-1 truncate">{holder.name}</span>
                  <span className="w-16 shrink-0 text-right tabular-nums text-muted-foreground">
                    {formatGigabytes(holder.bytes, t)}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <FormFeedback tone="danger">
            {otherBytes > 0
              ? t(
                  onRecheck ? lm.otherAppsCloseRecheck : lm.otherAppsCloseRetry,
                  {
                    place: place ?? t(lm.placeMemory),
                    size: formatGigabytes(otherBytes, t),
                  },
                )
              : unifiedFitsHardware
                ? t(
                    onRecheck
                      ? lm.closeOtherAppsRecheck
                      : lm.closeOtherAppsRetry,
                    { place: place ?? t(lm.placeMemory) },
                  )
                : t(lm.unloadNotEnough)}
          </FormFeedback>
        </>
      )}

      {reachable && !enough && otherBytes > 0 ? (
        <FormFeedback tone="warning">
          {t(lm.otherAppsOnPool, {
            pool,
            size: formatGigabytes(otherBytes, t),
          })}
        </FormFeedback>
      ) : reachable && !enough && remainingShortfallBytes > 0 ? (
        <FormFeedback tone="info">
          {t(lm.selectMore, {
            name: entry.model.name,
            size: formatGigabytes(remainingShortfallBytes, t),
          })}
        </FormFeedback>
      ) : null}

      {affectedNames.length > 0 ? (
        <FormFeedback tone="info">
          {t(lm.affectedUntilReload, { names: joinList(affectedNames, t) })}
        </FormFeedback>
      ) : null}

      {tooBig || !reachable ? (
        <p className="text-xs text-muted-foreground">
          {modelsLink(t(lm.title))}
        </p>
      ) : null}
    </div>
  );
}
