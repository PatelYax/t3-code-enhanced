import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";

import { applyHubAccount, readHubAccount } from "./hubAccount.ts";

const http = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        request.headers.authorization === "Bearer the-token"
          ? Response.json({
              models: ["allowed", "extra"],
              limits: [{ period: "daily", limit: 200, used: 50, resets_at: 4_102_444_800 }],
            })
          : new Response(null, { status: 401 }),
      ),
    ),
  ),
);

const source = JSON.stringify({
  url: "https://hub.example.com/v1/me",
  command: process.execPath,
  args: ["-e", "process.stdout.write('the-token')"],
});

it.live("shows the signed-in account's limits and only its models", () =>
  Effect.gen(function* () {
    const account = yield* readHubAccount(source, "2026-01-01T00:00:00.000Z");
    const [daily] = account.usageLimits.windows;
    assert.equal(daily?.label, "Daily · 50 of 200 tokens");
    assert.equal(daily?.usedPercent, 25);
    assert.equal(daily?.resetsAt, "2100-01-01T00:00:00.000Z");
    const model = (slug: string) => ({ slug, name: slug, isCustom: false, capabilities: null });
    const draft = applyHubAccount(
      {
        models: [model("other"), model("allowed")],
        updateRequiredModels: [{ slug: "new", name: "New", minVersion: "9.0.0" }],
      } as unknown as Parameters<typeof applyHubAccount>[0],
      account,
    );
    assert.deepEqual(
      draft.models.map((entry) => entry.slug),
      ["allowed", "extra"],
    );
    assert.isUndefined(draft.updateRequiredModels);
  }).pipe(Effect.provide(Layer.mergeAll(http, NodeServices.layer))),
);
