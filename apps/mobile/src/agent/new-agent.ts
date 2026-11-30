// Where a phone's New Agent runs: the same choice as the Web's quick create,
// with nothing picked by hand.
import {
  chooseLocalAgentPlacement,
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
  const { computer, runtime, model, effort, grantId } =
    chooseLocalAgentPlacement(computers);
  if (!computer) return "no_computer";
  if (!runtime || !model || !grantId) return "no_model";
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
          workspace_grant_id: grantId,
        },
      },
    },
  };
}
