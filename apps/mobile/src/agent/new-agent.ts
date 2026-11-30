// Where a phone's New Agent runs, chosen as the Web's quick create chooses
// it: the first online Computer (else the first, which takes the Agent once
// it connects), a ready Runtime with models, and that Runtime's default
// model and reasoning effort.
import {
  GENERAL_AGENT_DEFAULT_NAME,
  GENERAL_AGENT_INSTRUCTIONS,
} from "@linger/service-kit/agent-defaults";

import type { LocalComputer, TenantAgentCreateRequest } from "../api/types";

export interface NewAgentTarget {
  readonly computerName: string;
  readonly modelLabel: string;
  readonly request: TenantAgentCreateRequest;
}

/** Why no Agent can be created from the phone yet. */
export type NoTarget = "no_computer" | "no_model";

export function newAgentTarget(
  computers: readonly LocalComputer[],
): NewAgentTarget | NoTarget {
  const usable = computers.filter((computer) => !computer.upgrade_required);
  const computer = usable.find((item) => item.status === "online") ?? usable[0];
  if (!computer) return "no_computer";
  const runtime = computer.runtimes.find(
    (item) => item.status === "ready" && item.models.length > 0,
  );
  const grant = computer.workspace_grants[0];
  if (!runtime || !grant) return "no_model";
  const model =
    runtime.models.find((item) => item.is_default) ?? runtime.models[0];
  if (!model) return "no_model";
  const efforts = model.allowed_reasoning_effort ?? [];
  const effort =
    model.default_reasoning_effort &&
    efforts.includes(model.default_reasoning_effort)
      ? model.default_reasoning_effort
      : efforts[0];
  return {
    computerName: computer.display_name,
    modelLabel: model.label,
    request: {
      agent_type: "general",
      name: GENERAL_AGENT_DEFAULT_NAME,
      instructions: GENERAL_AGENT_INSTRUCTIONS,
      visibility_scope: "sponsor",
      runtime: {
        model: model.id,
        ...(effort ? { reasoning_effort: effort } : {}),
        placement: {
          type: "local",
          computer_id: computer.computer_id,
          runtime_type: runtime.type,
          workspace_grant_id: grant.grant_id,
        },
      },
    },
  };
}
