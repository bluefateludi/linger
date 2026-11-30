import { Add01Icon, ArrowLeft01Icon } from "@hugeicons/core-free-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ModalDialog } from "@/components/ui/modal-dialog";
import { SelectItem } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
  appNames,
  runtimeStatusLabels,
} from "@/features/local-computer/computer-readiness";
import { ComputerSetupInstructions } from "@/features/local-computer/computer-setup-instructions";
import { computerSetupMessages } from "@/features/local-computer/computer-setup.messages";
import {
  useCliInstallAvailable,
  useDesktopComputer,
} from "@/features/local-computer/desktop-computer";
import { DesktopComputerSetup } from "@/features/local-computer/desktop-computer-setup";
import { subscribeLocalComputerEnrollment } from "@/features/local-computer/local-computer-enrollment-events";
import { localComputersQueryKey } from "@/features/local-computer/local-computer-queries";
import { LocalRuntimeAuthenticationGuidance } from "@/features/local-computer/local-runtime-authentication-guidance";
import { LocalRuntimeInstallGuidance } from "@/features/local-computer/local-runtime-install-guidance";
import { LocalRuntimeUpdateGuidance } from "@/features/local-computer/local-runtime-update-guidance";
import {
  classifyPiLocalModelsState,
  piAuthRequiredStatusMessage,
  PiRuntimeSetupGuidance,
} from "@/features/local-computer/pi-runtime-setup-guidance";
import { RuntimeLogo } from "@/features/local-computer/runtime-logo";
import { ServerConnection } from "@/features/local-computer/server-connection";
import {
  actOnLocalComputerModel,
  invalidateOfflineComputer,
  localModelsQueryKey,
  localModelsQueryOptions,
  refreshLocalComputerModels,
} from "@/features/local-models/local-models-queries";
import {
  makeRoomSelection,
  makesRoom,
} from "@/features/local-models/local-models-rules";
import { TeamHubError } from "@/features/teamhub/teamhub-error";
import { useTeamHubRuntime } from "@/features/teamhub/teamhub-runtime";
import type {
  TeamHubAgentReasoningEffort,
  TeamHubLocalComputerPage,
  TeamHubLocalRuntimeType,
} from "@/features/teamhub/teamhub-types";
import { RichMessage, useT } from "@/i18n/use-translation";

import {
  QuickCreateGeneralAgent,
  type LocalAgentTarget,
} from "./quick-create-general-agent-page";
import { AgentCreationProgress } from "./agent-creation-progress";
import { createAgentMessages } from "./create-agent.messages";
import {
  LocalModelOptionStatus,
  PiLocalModelStatusPanel,
} from "./members/pi-local-model-panel";
import {
  formatLocalModelActionError,
  indexLocalModelsByPiModel,
  resolvePiLocalModelActionState,
  sortPiModelOptions,
} from "./members/pi-local-model-readiness";
import { runtimeModelLabel } from "./members/runtime-model-label";
import {
  ComputerStatus,
  ChoiceLabel,
  SettingSelect,
  StatusDot,
} from "./members/runtime-setting-rows";
import { reasoningEffortLabel } from "./members/use-agent-model-selection";

const localRuntimeLabels: Record<TeamHubLocalRuntimeType, string> = {
  claude: "Claude Code",
  codex: "Codex",
  pi: "Pi",
  antigravity: "Antigravity",
};

export function QuickCreateLocalAgentDialog({
  tenantId,
  onClose,
}: {
  tenantId: string;
  onClose: () => void;
}) {
  const { client } = useTeamHubRuntime();
  const t = useT();
  const queryClient = useQueryClient();
  const [computerId, setComputerId] = useState("");
  const [runtimeType, setRuntimeType] = useState<TeamHubLocalRuntimeType>();
  const [modelId, setModelId] = useState("");
  const [effort, setEffort] = useState<TeamHubAgentReasoningEffort>();
  const [target, setTarget] = useState<LocalAgentTarget>();
  const [unloadSelection, setUnloadSelection] = useState<{
    ids: string[];
    scopeKey: string;
  } | null>(null);
  const [localActionError, setLocalActionError] = useState<{
    message: string;
    scopeKey: string;
  } | null>(null);
  const [recheckError, setRecheckError] = useState<{
    message: string;
    scopeKey: string;
  } | null>(null);
  const desktop = useDesktopComputer();
  const cliInstallAvailable = useCliInstallAvailable();
  const desktopComputerId = desktop?.status?.computerId;
  const [connection, setConnection] = useState<{
    knownIds: ReadonlySet<string>;
    expectedId?: string;
  }>();
  useEffect(
    () =>
      subscribeLocalComputerEnrollment((event) => {
        if (event.tenantId === tenantId)
          setConnection((current) =>
            current ? { ...current, expectedId: event.computerId } : current,
          );
      }),
    [tenantId],
  );
  const computers = useQuery({
    queryKey: localComputersQueryKey(tenantId),
    queryFn: () => client.listTenantLocalComputers(tenantId),
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: (query) =>
      query.state.error ||
      target ||
      (!connection &&
        hasReadyLocalModel(
          query.state.data,
          computerId || desktopComputerId || "",
          runtimeType,
        ))
        ? false
        : 2_000,
  });
  // An offline Computer can take a new Agent; it runs once it connects.
  const selectableComputers =
    computers.isFetchedAfterMount && !computers.error
      ? (computers.data?.items.filter(
          (computer) => !computer.upgrade_required,
        ) ?? [])
      : [];
  const desktopComputer = selectableComputers.find(
    (computer) => computer.computer_id === desktopComputerId,
  );
  // A Computer is always chosen, as in the desktop app, so the Agent's
  // settings show at once: the one the desktop app runs on, else the first
  // online one, else the first; an offline one takes the Agent once it
  // connects.
  const defaultComputer =
    desktopComputer ??
    selectableComputers.find((computer) => computer.status === "online") ??
    selectableComputers[0];
  const selectedComputerId = computerId || defaultComputer?.computer_id || "";
  const selectedComputer = selectableComputers.find(
    (computer) => computer.computer_id === selectedComputerId,
  );
  const selectedRuntime =
    selectedComputer?.runtimes.find(
      (runtime) => runtime.type === runtimeType,
    ) ??
    selectedComputer?.runtimes.find(
      (runtime) => runtime.status === "ready" && runtime.models.length > 0,
    ) ??
    selectedComputer?.runtimes[0];
  const pending =
    computers.isPending ||
    (!computers.isFetchedAfterMount && computers.isFetching);
  // The desktop app connects its own computer, so it never shows the CLI
  // setup until the user asks to connect another one.
  const desktopSetupOpen =
    !computers.error && !connection && Boolean(desktop) && !desktopComputer;
  const setupOpen =
    !computers.error &&
    (Boolean(connection) || desktopSetupOpen || !selectableComputers.length);
  const connectedComputer = connection
    ? selectableComputers.find(
        (computer) =>
          computer.status === "online" &&
          (connection.expectedId
            ? computer.computer_id === connection.expectedId
            : !connection.knownIds.has(computer.computer_id)),
      )
    : undefined;
  const connectedReady = connectedComputer
    ? hasReadyLocalModel(
        { items: [connectedComputer] },
        connectedComputer.computer_id,
      )
    : false;
  const loginComputer = setupOpen ? connectedComputer : selectedComputer;
  const loginRuntime = setupOpen
    ? loginComputer?.runtimes.find(
        (runtime) => runtime.status === "authentication_required",
      )
    : selectedRuntime?.status === "authentication_required"
      ? selectedRuntime
      : undefined;
  const localModels = useQuery({
    ...localModelsQueryOptions(client, tenantId, selectedComputerId),
    // Load local-models whenever Pi is selected (for readiness badges and
    // load/Make room) or waiting on a model.
    enabled: Boolean(
      !setupOpen &&
      selectedComputerId &&
      (selectedRuntime?.type === "pi" ||
        selectedComputer?.runtimes.some(
          (runtime) =>
            runtime.type === "pi" &&
            runtime.status === "authentication_required",
        )),
    ),
  });
  const piModelsState = classifyPiLocalModelsState(localModels.data);
  const localModelsByPiModel = useMemo(
    () =>
      selectedRuntime?.type === "pi"
        ? indexLocalModelsByPiModel(localModels.data)
        : new Map(),
    [localModels.data, selectedRuntime?.type],
  );
  const modelOptions = useMemo(() => {
    const raw =
      selectedComputer?.workspace_grants.length &&
      selectedRuntime?.status === "ready"
        ? selectedRuntime.models
        : [];
    return selectedRuntime?.type === "pi"
      ? sortPiModelOptions(raw, localModelsByPiModel)
      : raw;
  }, [
    localModelsByPiModel,
    selectedComputer?.workspace_grants.length,
    selectedRuntime,
  ]);
  const selectedModel =
    modelOptions.find((model) => model.id === modelId) ?? modelOptions[0];
  const allowedEfforts = selectedModel?.allowed_reasoning_effort ?? [];
  const selectedEffort =
    effort && allowedEfforts.includes(effort)
      ? effort
      : selectedModel?.default_reasoning_effort &&
          allowedEfforts.includes(selectedModel.default_reasoning_effort)
        ? selectedModel.default_reasoning_effort
        : allowedEfforts[0];
  const selectedLocalEntry =
    selectedRuntime?.type === "pi" && selectedModel
      ? localModelsByPiModel.get(selectedModel.id)
      : undefined;
  const localModelScopeKey =
    selectedRuntime?.type === "pi" && selectedComputerId && selectedLocalEntry
      ? `${selectedComputerId}:${selectedLocalEntry.model.id}`
      : undefined;
  const localActionState =
    selectedRuntime?.type === "pi" && selectedModel
      ? resolvePiLocalModelActionState({
          computerOnline: selectedComputer?.status !== "offline",
          entry: selectedLocalEntry,
          view: localModels.data,
        })
      : { kind: "none" as const };
  const makeRoomCheck =
    localActionState.kind === "make_room" ? localActionState.check : undefined;
  const effectiveUnloadIds = useMemo(() => {
    if (!makeRoomCheck || !localModelScopeKey) return [];
    const loadedIds = new Set(
      makeRoomCheck.loaded.map((item) => item.model.id),
    );
    const raw =
      unloadSelection && unloadSelection.scopeKey === localModelScopeKey
        ? unloadSelection.ids
        : makeRoomSelection(makeRoomCheck);
    return raw.filter((id) => loadedIds.has(id));
  }, [localModelScopeKey, makeRoomCheck, unloadSelection]);
  const makeRoomEnough = makeRoomCheck
    ? makeRoomCheck.needBytes <= makeRoomCheck.pool.total_bytes &&
      makesRoom(makeRoomCheck, new Set(effectiveUnloadIds))
    : true;
  const loadMutation = useMutation({
    mutationFn: async (input: {
      computerId: string;
      modelId: string;
      nextTarget: LocalAgentTarget;
      scopeKey: string;
      unloadFirst?: string[];
    }) => {
      await actOnLocalComputerModel(client, tenantId, input.computerId, {
        action: "load",
        modelId: input.modelId,
        unloadFirst: input.unloadFirst,
      });
      return input;
    },
    onError: (cause, input) => {
      setLocalActionError({
        message: formatLocalModelActionError(cause, t),
        scopeKey: input.scopeKey,
      });
      if (
        cause instanceof TeamHubError &&
        cause.code === "LOCAL_COMPUTER_OFFLINE"
      ) {
        void invalidateOfflineComputer(queryClient, tenantId, input.computerId);
      } else {
        void queryClient.invalidateQueries({
          queryKey: localModelsQueryKey(tenantId, input.computerId),
        });
      }
    },
    onMutate: () => {
      setLocalActionError(null);
      setRecheckError(null);
    },
    onSuccess: (input) => {
      void queryClient.invalidateQueries({
        queryKey: localModelsQueryKey(tenantId, input.computerId),
      });
      setTarget(input.nextTarget);
    },
  });
  const recheckMutation = useMutation({
    mutationFn: async (input: { computerId: string; scopeKey: string }) => {
      await refreshLocalComputerModels(client, tenantId, input.computerId);
      return input;
    },
    onError: (cause, input) => {
      setRecheckError({
        message: formatLocalModelActionError(cause, t),
        scopeKey: input.scopeKey,
      });
      if (
        cause instanceof TeamHubError &&
        cause.code === "LOCAL_COMPUTER_OFFLINE"
      ) {
        void invalidateOfflineComputer(queryClient, tenantId, input.computerId);
      }
    },
    onMutate: () => {
      setRecheckError(null);
    },
    onSuccess: (input) => {
      void queryClient.invalidateQueries({
        queryKey: localModelsQueryKey(tenantId, input.computerId),
      });
    },
  });
  const activeLocalActionError =
    localModelScopeKey && localActionError?.scopeKey === localModelScopeKey
      ? localActionError.message
      : undefined;
  const activeRecheckError =
    localModelScopeKey && recheckError?.scopeKey === localModelScopeKey
      ? recheckError.message
      : undefined;
  const createLabel =
    localActionState.kind === "load"
      ? t(createAgentMessages.loadAndCreate)
      : localActionState.kind === "make_room"
        ? t(createAgentMessages.unloadAndCreate)
        : t(createAgentMessages.create);

  function clearLocalModelFeedback() {
    setLocalActionError(null);
    setRecheckError(null);
  }

  function selectComputer(value: string) {
    clearLocalModelFeedback();
    setComputerId(value);
    setRuntimeType(undefined);
    setModelId("");
    setEffort(undefined);
  }

  // Where the downloaded models of the selected Computer are managed.
  const modelsLink = (text: string) => (
    <Link
      className="whitespace-nowrap font-medium text-foreground underline underline-offset-2"
      onClick={onClose}
      to={`/t/${encodeURIComponent(tenantId)}/settings/models?computer=${encodeURIComponent(selectedComputerId)}`}
    >
      {text}
    </Link>
  );

  if (target)
    return (
      <ModalDialog
        onClose={onClose}
        size="md"
        title={t(createAgentMessages.title)}
      >
        <div className="px-5 py-4">
          <QuickCreateGeneralAgent
            tenantId={tenantId}
            localTarget={target}
            onCreated={onClose}
          />
        </div>
      </ModalDialog>
    );

  return (
    <ModalDialog
      onClose={() => {
        if (!loadMutation.isPending) onClose();
      }}
      size="md"
      title={t(createAgentMessages.title)}
      footer={
        !pending ? (
          <>
            <Button
              disabled={loadMutation.isPending}
              onClick={connection ? () => setConnection(undefined) : onClose}
            >
              {t(
                connection
                  ? createAgentMessages.back
                  : createAgentMessages.cancel,
              )}
            </Button>
            {connection ? (
              <Button
                tone="primary"
                disabled={!connectedReady}
                onClick={() => {
                  if (!connectedComputer) return;
                  selectComputer(connectedComputer.computer_id);
                  setConnection(undefined);
                }}
              >
                {t(createAgentMessages.useThisComputer)}
              </Button>
            ) : !setupOpen ? (
              <Button
                tone="primary"
                loading={loadMutation.isPending}
                disabled={
                  !selectedComputer ||
                  !selectedRuntime ||
                  !selectedModel ||
                  loadMutation.isPending ||
                  (localActionState.kind === "make_room" && !makeRoomEnough)
                }
                onClick={() => {
                  if (!selectedComputer || !selectedRuntime || !selectedModel)
                    return;
                  const nextTarget: LocalAgentTarget = {
                    computerId: selectedComputer.computer_id,
                    workspaceGrantId:
                      selectedComputer.workspace_grants[0]!.grant_id,
                    runtimeType: selectedRuntime.type,
                    model: selectedModel.id,
                    reasoningEffort: selectedEffort,
                  };
                  if (
                    localActionState.kind === "load" ||
                    localActionState.kind === "make_room"
                  ) {
                    loadMutation.mutate({
                      computerId: selectedComputer.computer_id,
                      modelId: localActionState.entry.model.id,
                      nextTarget,
                      scopeKey: `${selectedComputer.computer_id}:${localActionState.entry.model.id}`,
                      unloadFirst:
                        localActionState.kind === "make_room"
                          ? effectiveUnloadIds
                          : undefined,
                    });
                    return;
                  }
                  setTarget(nextTarget);
                }}
              >
                {createLabel}
              </Button>
            ) : null}
          </>
        ) : undefined
      }
    >
      <div
        className={`min-w-0 ${pending || computers.error || setupOpen ? "space-y-4 px-5 py-4" : "space-y-1 px-3 pb-2"}`}
      >
        {pending ? (
          <div className="flex justify-center px-4 py-3">
            <AgentCreationProgress stage="preparing" />
          </div>
        ) : computers.error ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 text-sm text-app-danger"
          >
            {t(createAgentMessages.computersUnavailable)}
            <Button onClick={() => void computers.refetch()} size="compact">
              {t(createAgentMessages.retry)}
            </Button>
          </div>
        ) : desktop && desktopSetupOpen ? (
          <DesktopComputerSetup desktop={desktop} />
        ) : setupOpen ? (
          <>
            {connection && selectableComputers.length > 0 ? (
              <Button
                size="compact"
                tone="ghost"
                onClick={() => setConnection(undefined)}
              >
                <Icon icon={ArrowLeft01Icon} size={14} />{" "}
                {t(createAgentMessages.backToComputers)}
              </Button>
            ) : null}
            <ComputerSetupInstructions
              connected={Boolean(connectedComputer)}
              waitingForNewComputer={Boolean(connection)}
            />
            {connectedComputer ? (
              <p className="text-sm" role="status">
                {t(createAgentMessages.connected, {
                  name: connectedComputer.display_name,
                })}
              </p>
            ) : null}
            {connectedComputer && !connectedComputer.workspace_grants.length ? (
              <p className="text-xs text-app-muted" role="status">
                {t(createAgentMessages.authorizeWorkspace)}
              </p>
            ) : null}
            <ServerConnection tenantId={tenantId} />
          </>
        ) : (
          <>
            <SettingSelect
              aria-label={t(createAgentMessages.computer)}
              disabled={loadMutation.isPending}
              label={t(createAgentMessages.computer)}
              onValueChange={selectComputer}
              placeholder={t(createAgentMessages.selectComputer)}
              value={selectedComputerId}
            >
              {selectableComputers.map((computer) => (
                <SelectItem
                  key={computer.computer_id}
                  triggerLabel={
                    <ChoiceLabel
                      name={computer.display_name}
                      status={<ComputerStatus computer={computer} />}
                    />
                  }
                  value={computer.computer_id}
                >
                  <ChoiceLabel
                    name={computer.display_name}
                    status={<ComputerStatus computer={computer} labelled />}
                  />
                </SelectItem>
              ))}
            </SettingSelect>
            {cliInstallAvailable ? (
              // Starts where the value's text does.
              <p className="pb-1 pl-[calc(7rem+1.5rem+1px)] text-xs">
                <button
                  className="inline-flex items-center gap-1 rounded-sm text-app-info hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                  disabled={loadMutation.isPending}
                  onClick={() =>
                    setConnection({
                      knownIds: new Set(
                        computers.data?.items.map(
                          (computer) => computer.computer_id,
                        ),
                      ),
                    })
                  }
                  type="button"
                >
                  <Icon icon={Add01Icon} size={12} />
                  {t(createAgentMessages.connectNewComputer)}
                </button>
              </p>
            ) : null}
            {selectedComputer ? (
              <>
                <SettingSelect
                  aria-label={t(createAgentMessages.runtime)}
                  disabled={
                    !selectedComputer.runtimes.length || loadMutation.isPending
                  }
                  label={t(createAgentMessages.runtime)}
                  onValueChange={(value) => {
                    clearLocalModelFeedback();
                    setRuntimeType(value as TeamHubLocalRuntimeType);
                    setModelId("");
                    setEffort(undefined);
                  }}
                  placeholder={t(createAgentMessages.noRuntimes)}
                  value={selectedRuntime?.type ?? ""}
                >
                  {selectedComputer.runtimes.map((runtime) => (
                    <SelectItem
                      key={runtime.type}
                      triggerLabel={
                        <ChoiceLabel
                          leading={<RuntimeLogo type={runtime.type} />}
                          name={localRuntimeLabels[runtime.type]}
                        />
                      }
                      value={runtime.type}
                    >
                      <ChoiceLabel
                        leading={<RuntimeLogo type={runtime.type} />}
                        name={localRuntimeLabels[runtime.type]}
                        status={
                          <>
                            <StatusDot
                              tone={runtime.status === "ready" ? "ok" : "warn"}
                            />
                            {t(
                              runtime.type === "pi" &&
                                runtime.status === "authentication_required"
                                ? piAuthRequiredStatusMessage(piModelsState)
                                : runtimeStatusLabels[runtime.status],
                            )}
                          </>
                        }
                      />
                    </SelectItem>
                  ))}
                </SettingSelect>
                <SettingSelect
                  aria-label={t(createAgentMessages.model)}
                  disabled={!modelOptions.length || loadMutation.isPending}
                  label={t(createAgentMessages.model)}
                  onValueChange={(value) => {
                    clearLocalModelFeedback();
                    setModelId(value);
                    setEffort(undefined);
                  }}
                  placeholder={t(createAgentMessages.noModels)}
                  value={selectedModel?.id ?? ""}
                >
                  {modelOptions.map((model) => {
                    const label = runtimeModelLabel(model, t);
                    const localEntry = localModelsByPiModel.get(model.id);
                    return (
                      <SelectItem
                        key={model.id}
                        triggerLabel={
                          localEntry ? (
                            <ChoiceLabel
                              name={label}
                              status={
                                <LocalModelOptionStatus entry={localEntry} />
                              }
                            />
                          ) : undefined
                        }
                        value={model.id}
                      >
                        {localEntry ? (
                          <ChoiceLabel
                            name={label}
                            status={
                              <LocalModelOptionStatus entry={localEntry} />
                            }
                          />
                        ) : (
                          label
                        )}
                      </SelectItem>
                    );
                  })}
                </SettingSelect>
                {selectedRuntime?.type === "pi" && modelOptions.length > 0 ? (
                  <p className="pb-1 pl-[calc(7rem+0.75rem)] text-xs text-muted-foreground">
                    <RichMessage
                      message={createAgentMessages.manageModels}
                      tags={{ link: modelsLink }}
                    />
                  </p>
                ) : null}
                <SettingSelect
                  aria-label={t(createAgentMessages.thinkingEffort)}
                  disabled={!allowedEfforts.length || loadMutation.isPending}
                  label={t(createAgentMessages.thinkingEffort)}
                  onValueChange={(value) => setEffort(value)}
                  placeholder={t(createAgentMessages.effortNotSupported)}
                  value={selectedEffort ?? ""}
                >
                  {allowedEfforts.map((value) => (
                    <SelectItem key={value} value={value}>
                      {reasoningEffortLabel(value, t)}
                    </SelectItem>
                  ))}
                </SettingSelect>
                {selectedRuntime?.type === "pi" ? (
                  <div className="px-2.5 pt-1 empty:hidden">
                    <PiLocalModelStatusPanel
                      actionError={activeLocalActionError}
                      actionState={localActionState}
                      computerName={selectedComputer.display_name}
                      disabled={loadMutation.isPending}
                      modelsLink={modelsLink}
                      onRecheck={
                        localModelScopeKey
                          ? () =>
                              recheckMutation.mutate({
                                computerId: selectedComputer.computer_id,
                                scopeKey: localModelScopeKey,
                              })
                          : undefined
                      }
                      onToggleUnload={
                        localModelScopeKey
                          ? (unloadModelId, checked) =>
                              setUnloadSelection({
                                ids: checked
                                  ? [...effectiveUnloadIds, unloadModelId]
                                  : effectiveUnloadIds.filter(
                                      (id) => id !== unloadModelId,
                                    ),
                                scopeKey: localModelScopeKey,
                              })
                          : undefined
                      }
                      recheckError={activeRecheckError}
                      rechecking={recheckMutation.isPending}
                      selectedUnloadIds={effectiveUnloadIds}
                      view={localModels.data}
                    />
                  </div>
                ) : null}
                {!selectedModel && !loginRuntime ? (
                  selectedComputer &&
                  selectedRuntime?.status === "incompatible" ? (
                    <LocalRuntimeUpdateGuidance
                      computerName={selectedComputer.display_name}
                      diagnosticMessage={selectedRuntime.message}
                      platform={selectedComputer.platform}
                      runtimeType={selectedRuntime.type}
                    />
                  ) : selectedComputer &&
                    selectedRuntime?.status === "unknown" ? (
                    <div
                      className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground"
                      role="status"
                    >
                      <Spinner size={14} />
                      <span>
                        {t(computerSetupMessages.checkingRuntimeBody, {
                          app: appNames[selectedRuntime.type],
                          computer: selectedComputer.display_name,
                        })}
                      </span>
                    </div>
                  ) : selectedComputer &&
                    selectedRuntime?.status === "error" ? (
                    <div
                      className="rounded-lg border border-[var(--app-status-warning-border)] bg-[var(--app-status-warning-surface)] p-3 text-xs text-app-body"
                      role="alert"
                    >
                      <p className="font-medium text-foreground">
                        {t(computerSetupMessages.runtimeCheckFailedTitle, {
                          app: appNames[selectedRuntime.type],
                        })}
                      </p>
                      {selectedRuntime.message ? (
                        <p className="mt-1 font-mono text-muted-foreground">
                          {selectedRuntime.message}
                        </p>
                      ) : null}
                    </div>
                  ) : selectedRuntime?.type === "pi" ? (
                    <p className="text-xs text-muted-foreground" role="status">
                      <RichMessage
                        message={createAgentMessages.downloadModel}
                        tags={{ link: modelsLink }}
                      />
                    </p>
                  ) : selectedComputer &&
                    selectedRuntime?.status === "not_installed" ? (
                    <div role="status">
                      <LocalRuntimeInstallGuidance
                        computerName={selectedComputer.display_name}
                        platform={selectedComputer.platform}
                        runtimeTypes={[selectedRuntime.type]}
                      />
                    </div>
                  ) : (
                    <p className="text-xs text-app-muted" role="status">
                      {t(createAgentMessages.noRuntimeModels)}
                    </p>
                  )
                ) : null}
              </>
            ) : null}
          </>
        )}
        {loginComputer && loginRuntime ? (
          !setupOpen && loginRuntime.type === "pi" ? (
            <PiRuntimeSetupGuidance
              computer={loginComputer}
              computerName={loginComputer.display_name}
              isLoadingModels={localModels.isLoading}
              modelsLink={modelsLink}
              state={piModelsState}
            />
          ) : (
            <div className="text-xs text-app-muted" role="status">
              <LocalRuntimeAuthenticationGuidance
                computer={loginComputer}
                computerName={loginComputer.display_name}
                runtimeType={loginRuntime.type}
              />
            </div>
          )
        ) : null}
      </div>
    </ModalDialog>
  );
}

function hasReadyLocalModel(
  page: TeamHubLocalComputerPage | undefined,
  computerId: string,
  runtimeType?: TeamHubLocalRuntimeType,
) {
  return (
    page?.items.some(
      (computer) =>
        (!computerId || computer.computer_id === computerId) &&
        computer.status === "online" &&
        computer.workspace_grants.length > 0 &&
        computer.runtimes.some(
          (runtime) =>
            (!runtimeType || runtime.type === runtimeType) &&
            runtime.status === "ready" &&
            runtime.models.length > 0,
        ),
    ) ?? false
  );
}
