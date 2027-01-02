import * as dns from "node:dns/promises";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

const { workflow, step, agent, ask, title, tags } = T3;

const ProviderId = Schema.Literals(["codex", "antigravity", "hermes", "pi"]);

const Payload = Schema.Struct({
  project: Schema.String,
  question: Schema.String,
  providers: Schema.optional(Schema.Array(ProviderId)),
  targetEnvironment: Schema.optional(Schema.String),
  wakeUrl: Schema.optional(Schema.String),
});

const Opinion = Schema.Struct({
  rootCauseOrThesis: Schema.String,
  recommendation: Schema.String,
  evidence: Schema.Array(Schema.String),
  risks: Schema.Array(Schema.String),
  confidence: Schema.Literals(["high", "medium", "low"]),
});

const ReadyEntry = Schema.Struct({
  id: ProviderId,
  model: Schema.String,
});

const DiscoveryResult = Schema.Struct({
  ready: Schema.Array(ReadyEntry),
  environmentId: Schema.NullOr(Schema.String),
  wakeUrl: Schema.NullOr(Schema.String),
  wakeTimeoutSec: Schema.Number,
});

type ProviderName = "codex" | "antigravity" | "hermes" | "pi";
const PRIVATE_SUFFIXES = [".ts.net", ".local", ".lan"];

function isPrivateOrTailnetIp(raw: string): boolean {
  const ip = raw.trim().replace(/^\[|\]$/g, "");
  const kind = net.isIP(ip);
  if (kind === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (kind === 6) {
    const low = ip.toLowerCase();
    if (low === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(low);
    if (mapped) return isPrivateOrTailnetIp(mapped[1]);
    const head = low.split(":")[0];
    return /^[0-9a-f]{1,4}$/.test(head) && (parseInt(head, 16) & 0xfe00) === 0xfc00;
  }
  return false;
}

async function safeWake(rawUrl: string, timeoutSec: number): Promise<void> {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported wakeUrl protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) throw new Error("wakeUrl must not embed credentials");
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const ipKind = net.isIP(host);
  if (ipKind) {
    if (!isPrivateOrTailnetIp(host)) throw new Error(`wakeUrl IP is not private/tailnet: ${host}`);
  } else {
    const okHost = host === "localhost" || PRIVATE_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length);
    if (!okHost) throw new Error(`wakeUrl host must be localhost or .ts.net/.local/.lan: ${host}`);
    const records = await dns.lookup(host, { all: true });
    if (!records.length || records.some((r) => !isPrivateOrTailnetIp(r.address))) {
      throw new Error(`wakeUrl resolved outside private/tailnet range: ${host}`);
    }
  }
  const res = await fetch(parsed.toString(), {
    method: "POST",
    redirect: "error",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(Math.max(1, Math.min(120, timeoutSec)) * 1000),
  });
  if (!res.ok) throw new Error(`Wake endpoint returned HTTP ${res.status}`);
  const text = await res.text();
  if (text.trim()) {
    try {
      const data = JSON.parse(text) as { ok?: boolean; awake?: boolean; error?: string };
      if (data.ok === false || data.awake === false) {
        throw new Error(data.error ?? "awake=false");
      }
    } catch (err) {
      if (err instanceof SyntaxError) return;
      throw err;
    }
  }
}

function readReadyModel(id: ProviderName): string | null {
  const t3Home = process.env.T3CODE_HOME || path.join(os.homedir(), ".t3");
  const filePath = path.join(t3Home, "caches", `${id}.json`);
  const hidden = new Set<string>();
  const settingsFile = path.join(t3Home, "userdata", "settings.json");
  if (fs.existsSync(settingsFile)) {
    try {
      const settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
      const list = settings?.providerModelPreferences?.[id]?.hiddenModels;
      if (Array.isArray(list)) for (const slug of list) if (typeof slug === "string") hidden.add(slug);
    } catch {
      hidden.clear();
    }
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const prov = raw?.provider ?? raw;
    if (prov?.status !== "ready") return null;
    const models = Array.isArray(prov?.models) ? prov.models : [];
    const visible = models.filter((m: { slug?: unknown }) => typeof m?.slug === "string" && !hidden.has(m.slug));
    const def = visible.find((m: { isDefault?: boolean }) => m?.isDefault) ?? visible[0];
    return typeof def?.slug === "string" ? def.slug : null;
  } catch {
    return null;
  }
}

function resolveMachine(rawTarget: string | undefined, explicitWakeUrl: string | undefined) {
  const filePath = path.join(os.homedir(), ".kelin", "delegate.json");
  let machines: Record<string, { environmentId?: string; wakeUrl?: string; wakeTimeoutSec?: number }> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (parsed?.machines && typeof parsed.machines === "object" && !Array.isArray(parsed.machines)) {
      machines = parsed.machines;
    }
  } catch {
    machines = {};
  }
  if (rawTarget && Object.hasOwn(machines, rawTarget)) {
    const entry = machines[rawTarget] ?? {};
    return {
      environmentId: typeof entry.environmentId === "string" && entry.environmentId.trim() ? entry.environmentId.trim() : null,
      wakeUrl: explicitWakeUrl ?? (typeof entry.wakeUrl === "string" && entry.wakeUrl.trim() ? entry.wakeUrl.trim() : null),
      wakeTimeoutSec: typeof entry.wakeTimeoutSec === "number" && Number.isFinite(entry.wakeTimeoutSec) ? entry.wakeTimeoutSec : 45,
    };
  }
  return {
    environmentId: rawTarget?.trim() || null,
    wakeUrl: explicitWakeUrl?.trim() || null,
    wakeTimeoutSec: 45,
  };
}

workflow(
  "kelin-tri-diagnose",
  {
    version: 1,
    payload: Payload,
    asks: {
      verdict: "Tri-Agent Council Decision",
    },
  },
  Effect.fn(function* (payload) {
    yield* title(`tri-diagnose: ${payload.question.slice(0, 140)}`);
    yield* tags(["kelin-stack", "tri-diagnose"]);

    const wanted = payload.providers ?? (["codex", "antigravity", "hermes", "pi"] as const);

    const discovery = yield* step(
      "discover-ready-providers",
      { returns: DiscoveryResult },
      Effect.try(() => {
        const ready: Array<{ id: ProviderName; model: string }> = [];
        for (const id of wanted) {
          const model = readReadyModel(id);
          if (model) ready.push({ id, model });
        }
        if (ready.length === 0) {
          throw new Error(`No ready T3 provider found among: ${wanted.join(", ")}`);
        }
        const target = resolveMachine(payload.targetEnvironment, payload.wakeUrl);
        return { ready, ...target };
      }),
    );

    if (discovery.wakeUrl) {
      yield* step(
        "wake-target-machine",
        { returns: Schema.Struct({ ok: Schema.Boolean }) },
        Effect.tryPromise(async () => {
          await safeWake(discovery.wakeUrl!, discovery.wakeTimeoutSec);
          return { ok: true };
        }),
      );
    }

    const envOpt = discovery.environmentId ? { environment: discovery.environmentId } : {};

    const results = yield* Effect.all(
      discovery.ready.map((entry) =>
        agent.try(`consult-${entry.id}`, {
          project: payload.project,
          ...envOpt,
          workspace: { type: "root" },
          model: {
            instanceId: entry.id,
            model: entry.model,
            ...(entry.id === "codex"
              ? { options: [{ id: "reasoningEffort", value: "high" }] }
              : entry.id === "hermes"
                ? { options: [{ id: "reasoning_effort", value: "high" }] }
                : {}),
          },
          interactionMode: "plan",
          runtimeMode: "auto",
          title: `tri-diagnose [${entry.id}]`,
          timeout: "20 minutes",
          returns: Opinion,
          brief: [
            `你是 kelin-stack 多模型并行只读会诊成员之一（当前身份：${entry.id}）。`,
            `严禁修改任何代码、严禁建分支或执行破坏性操作。`,
            `会诊问题：${payload.question}`,
            ``,
            `请独立查证代码与实证证据，调用 t3_submit_output 返回结构化结论：rootCauseOrThesis / recommendation / evidence / risks / confidence。`,
          ].join("\n"),
        }),
      ),
      { concurrency: 3 },
    );

    const panel = discovery.ready.map((entry, idx) => {
      const r = results[idx];
      if (r && r.outcome === "done") {
        return {
          provider: entry.id,
          model: entry.model,
          status: "done",
          thread: r.thread,
          opinion: r.value,
        };
      }
      return {
        provider: entry.id,
        model: entry.model,
        status: "failed",
        reason: r?.outcome === "failed" ? r.reason : "unknown",
      };
    });

    const skipped = wanted.filter((id) => !discovery.ready.some((r) => r.id === id));

    const choice = yield* ask("pick-direction", {
      kind: "verdict",
      title: `多模型会诊完成（${panel.filter((p) => p.status === "done").length}/${wanted.length} 已回复）：${payload.question.slice(0, 70)}`,
      choices: ["Adopt Consensus", "Follow Codex", "Follow Antigravity", "Follow Hermes", "Follow Pi", "Done"],
      timeout: "48 hours",
      data: {
        question: payload.question,
        skippedNotReady: skipped,
        panel,
      },
    });

    return {
      decision: Option.isSome(choice) ? choice.value.choice : "timed-out",
      skippedNotReady: skipped,
      panel,
    };
  }),
);
