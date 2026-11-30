import { describe, expect, it } from "vitest";

import type { LocalComputer } from "../api/types";
import { newAgentTarget } from "./new-agent";

function computer(
  id: string,
  status: "online" | "offline",
  ready = true,
): LocalComputer {
  return {
    computer_id: id,
    display_name: `Mac ${id}`,
    status,
    upgrade_required: false,
    active_operations: 0,
    workspace_grants: [{ grant_id: `grant_${id}`, label: "Home" }],
    runtimes: [
      {
        type: "codex",
        status: ready ? "ready" : "not_installed",
        models: ready
          ? [
              { id: "small", label: "Small" },
              {
                id: "big",
                label: "Big",
                is_default: true,
                allowed_reasoning_effort: ["low", "medium"],
                default_reasoning_effort: "medium",
              },
            ]
          : [],
      },
    ],
  } as unknown as LocalComputer;
}

describe("newAgentTarget", () => {
  it("places the Agent on the first online Computer's default model", () => {
    const target = newAgentTarget([
      computer("a", "offline"),
      computer("b", "online"),
    ]);
    if (typeof target === "string") throw new Error(target);
    expect(target.computerName).toBe("Mac b");
    expect(target.request.runtime).toEqual({
      model: "big",
      reasoning_effort: "medium",
      placement: {
        type: "local",
        computer_id: "b",
        runtime_type: "codex",
        workspace_grant_id: "grant_b",
      },
    });
  });

  it("says why nothing can be created", () => {
    expect(newAgentTarget([])).toBe("no_computer");
    expect(newAgentTarget([computer("a", "online", false)])).toBe("no_model");
  });
});
