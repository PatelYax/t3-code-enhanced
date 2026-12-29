import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  providerModelsFromSettings,
  type ServerProviderDraft,
} from "@t3tools/provider-core/server/snapshotProbe";
import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
  clampPercent,
} from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/** Set by the desktop for Microsoft sign-in profiles: where to read this user's account. */
export const HUB_ACCOUNT_ENV = "AI_HUB_ACCOUNT";

const HubAccountSource = Schema.fromJsonString(
  Schema.Struct({
    url: Schema.String,
    command: Schema.String,
    args: Schema.Array(Schema.String),
  }),
);
const HubAccountResponse = Schema.Struct({
  models: Schema.Array(Schema.String),
  limits: Schema.Array(
    Schema.Struct({
      period: Schema.Literals(["daily", "weekly", "monthly"]),
      limit: Schema.Number,
      used: Schema.Number,
      resets_at: Schema.Number,
    }),
  ),
});

// The ids match Codex's primary and secondary windows so live updates replace these rows.
const PERIODS = {
  daily: { id: "primary", kind: "session", label: "Daily", minutes: 1440 },
  weekly: { id: "secondary", kind: "weekly", label: "Weekly", minutes: 10_080 },
  monthly: { id: "monthly", kind: "monthly", label: "Monthly", minutes: 43_200 },
} as const;

const count = (value: number) => value.toLocaleString("en-US");

function toWindow(
  entry: (typeof HubAccountResponse.Type)["limits"][number],
): ServerProviderUsageWindow {
  const period = PERIODS[entry.period];
  const unlimited = entry.limit < 0;
  const resetsAt = DateTime.make(entry.resets_at * 1000);
  return {
    id: period.id,
    kind: period.kind,
    label: unlimited
      ? `${period.label} · ${count(entry.used)} tokens used, no limit`
      : `${period.label} · ${count(entry.used)} of ${count(entry.limit)} tokens`,
    usedPercent: unlimited
      ? 0
      : entry.limit === 0
        ? 100
        : clampPercent((entry.used / entry.limit) * 100),
    windowDurationMins: period.minutes,
    ...(Option.isSome(resetsAt) ? { resetsAt: DateTime.formatIso(resetsAt.value) } : {}),
  };
}

export interface HubAccount {
  readonly models: ReadonlyArray<string>;
  readonly usageLimits: ServerProviderUsageLimits;
}

/** Replace Codex's own usage and catalog with what the signed-in account allows. */
export function applyHubAccount(
  draft: ServerProviderDraft,
  account: HubAccount,
): ServerProviderDraft {
  const { updateRequiredModels: _updateRequiredModels, ...rest } = draft;
  const result = { ...rest, usageLimits: account.usageLimits };
  if (account.models.length === 0) return result;
  const known = providerModelsFromSettings(
    draft.models,
    account.models,
    draft.models.find((model) => model.capabilities)?.capabilities ?? null,
  );
  const allowed = account.models.flatMap((slug) => known.filter((model) => model.slug === slug));
  const hasDefault = allowed.some((model) => model.isDefault);
  return {
    ...result,
    models: allowed.map((model, index) =>
      !hasDefault && index === 0 ? { ...model, isDefault: true } : model,
    ),
  };
}

const decodeHubAccountSource = Schema.decodeEffect(HubAccountSource);

const fetchHubAccount = Effect.fn("HubAccount.fetch")(function* (source: string) {
  const { url, command, args } = yield* decodeHubAccountSource(source);
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const token = (yield* spawner.string(ChildProcess.make(command, args))).trim();
  const http = yield* HttpClient.HttpClient;
  return yield* http
    .execute(HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(token)))
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(HubAccountResponse)),
    );
});

export const readHubAccount = (source: string, checkedAt: string) =>
  fetchHubAccount(source).pipe(
    Effect.timeout("10 seconds"),
    Effect.map((account): HubAccount => ({
      models: account.models,
      usageLimits: makeUsageLimits({ checkedAt, windows: account.limits.map(toWindow) }),
    })),
    Effect.orElseSucceed((): HubAccount => ({
      models: [],
      usageLimits: makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Could not read your usage. Check that you are signed in.",
      }),
    })),
  );
