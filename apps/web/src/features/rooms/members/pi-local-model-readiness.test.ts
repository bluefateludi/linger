import { describe, expect, it } from "vitest";

import {
  gb,
  gpuPool,
  labView,
  localModel,
  modelView,
} from "@/features/local-models/local-models-test-support";
import { TeamHubError } from "@/features/teamhub/teamhub-error";
import { translate } from "@/i18n/language";

import {
  formatLocalModelActionError,
  indexLocalModelsByPiModel,
  localModelReadinessRank,
  resolvePiLocalModelActionState,
  sortPiModelOptions,
} from "./pi-local-model-readiness";

describe("pi local model readiness helpers", () => {
  it("ranks readiness loaded -> loading -> idle -> failed and preserves non-local models first", () => {
    expect(localModelReadinessRank("loaded")).toBe(0);
    expect(localModelReadinessRank(undefined)).toBe(0);
    expect(localModelReadinessRank("loading")).toBe(1);
    expect(localModelReadinessRank("idle")).toBe(2);
    expect(localModelReadinessRank("failed")).toBe(3);

    const view = labView({
      models: [
        modelView(
          localModel({
            id: "failed:Q4_K_M",
            name: "Failed",
            pi_model: "localmodels-library/failed",
            state: "failed",
          }),
        ),
        modelView(
          localModel({
            id: "idle:Q4_K_M",
            name: "Idle",
            pi_model: "localmodels-library/idle",
            state: "idle",
          }),
        ),
        modelView(
          localModel({
            id: "loading:Q4_K_M",
            name: "Loading",
            pi_model: "localmodels-library/loading",
            state: "loading",
          }),
        ),
        modelView(
          localModel({
            id: "loaded:Q4_K_M",
            name: "Loaded",
            pi_model: "localmodels-library/loaded",
            state: "loaded",
          }),
        ),
        modelView(
          localModel({
            error: { code: "DOWNLOAD_FAILED" },
            id: "stopped:Q4_K_M",
            name: "Stopped",
            pi_model: "localmodels-library/stopped",
            state: "failed",
          }),
        ),
        modelView(
          localModel({
            download: {
              bytes_per_second: 50_000_000,
              done_bytes: 500,
              step: "download",
              total_bytes: 1_000,
            },
            id: "downloading:Q4_K_M",
            name: "Downloading",
            pi_model: "localmodels-library/downloading",
            state: "downloading",
          }),
        ),
      ],
    });
    const byPi = indexLocalModelsByPiModel(view);
    expect(byPi.has("localmodels-library/stopped")).toBe(false);
    expect(byPi.has("localmodels-library/downloading")).toBe(false);

    const sorted = sortPiModelOptions(
      [
        { id: "localmodels-library/failed" },
        { id: "localmodels-library/idle" },
        { id: "anthropic/claude-sonnet" },
        { id: "localmodels-library/loading" },
        { id: "localmodels-library/loaded" },
      ],
      byPi,
    );
    expect(sorted.map((item) => item.id)).toEqual([
      "anthropic/claude-sonnet",
      "localmodels-library/loaded",
      "localmodels-library/loading",
      "localmodels-library/idle",
      "localmodels-library/failed",
    ]);
  });

  it("classifies action states across loaded, loading, load, make_room, offline, and non-owner", () => {
    const loadedEntry = localModel({
      id: "loaded:Q4_K_M",
      memory_bytes: gb(20),
      name: "Loaded",
      pi_model: "localmodels-library/loaded",
      pool: "gpu:0",
      state: "loaded",
    });
    const idleFits = localModel({
      id: "small:Q4_K_M",
      memory_bytes: gb(3),
      name: "Small",
      pi_model: "localmodels-library/small",
      pool: "gpu:0",
      state: "idle",
    });
    const idleTight = localModel({
      id: "large:Q4_K_M",
      memory_bytes: gb(12),
      name: "Large",
      pi_model: "localmodels-library/large",
      pool: "gpu:0",
      state: "idle",
    });
    const loadingEntry = localModel({
      id: "loading:Q4_K_M",
      memory_bytes: gb(4),
      name: "Loading",
      pi_model: "localmodels-library/loading",
      pool: "gpu:0",
      state: "loading",
    });
    const view = labView({
      models: [
        modelView(loadedEntry),
        modelView(idleFits),
        modelView(idleTight),
        modelView(loadingEntry),
      ],
      pools: [gpuPool(0, 24, [{ gb: 20, id: loadedEntry.id, name: "Loaded" }])],
    });
    const byPi = indexLocalModelsByPiModel(view);

    expect(
      resolvePiLocalModelActionState({
        computerOnline: true,
        entry: byPi.get("localmodels-library/loaded"),
        view,
      }),
    ).toEqual({ kind: "none" });
    expect(
      resolvePiLocalModelActionState({
        computerOnline: true,
        entry: byPi.get("localmodels-library/loading"),
        view,
      }).kind,
    ).toBe("loading");
    expect(
      resolvePiLocalModelActionState({
        computerOnline: true,
        entry: byPi.get("localmodels-library/small"),
        view,
      }).kind,
    ).toBe("load");
    expect(
      resolvePiLocalModelActionState({
        computerOnline: true,
        entry: byPi.get("localmodels-library/large"),
        view,
      }).kind,
    ).toBe("make_room");
    expect(
      resolvePiLocalModelActionState({
        computerOnline: false,
        entry: byPi.get("localmodels-library/large"),
        view,
      }),
    ).toMatchObject({ kind: "readonly", reason: "offline" });
    expect(
      resolvePiLocalModelActionState({
        computerOnline: true,
        entry: byPi.get("localmodels-library/large"),
        view: { ...view, viewer_is_owner: false },
      }),
    ).toMatchObject({ kind: "readonly", reason: "not_owner" });
  });

  it("formats structured LOCAL_MODEL_NO_ROOM refusals with exact shortfall bytes", () => {
    const error = new TeamHubError({
      code: "LOCAL_MODEL_NO_ROOM",
      details: [
        { field: "need_bytes", reason: String(gb(10)) },
        { field: "free_bytes", reason: String(gb(6)) },
        { field: "shortfall_bytes", reason: String(gb(4)) },
      ],
      message: "no room",
      status: 409,
    });
    expect(formatLocalModelActionError(error, translate)).toBe(
      "Needs 4 GB more free memory (6 GB free, 10 GB minimum required).",
    );
  });
});
