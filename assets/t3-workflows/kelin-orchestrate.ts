import * as dns from "node:dns/promises";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

const { workflow, step, agent, ask, stop, title, tags } = T3;

const ProviderId = Schema.Literals(["codex", "antigravity", "hermes", "pi"]);

const Payload = Schema.Struct({
  project: Schema.String,
  task: Schema.String,
  mode: Schema.optional(Schema.Literals(["feature", "fix", "light", "legacy"])),
  planner: Schema.optional(ProviderId),
  builder: Schema.optional(ProviderId),
  reviewer: Schema.optional(ProviderId),
  plannerModel: Schema.optional(Schema.String),
  builderModel: Schema.optional(Schema.String),
  reviewerModel: Schema.optional(Schema.String),
  worktreeBase: Schema.optional(Schema.String),
  useRootWorkspace: Schema.optional(Schema.Boolean),
  targetEnvironment: Schema.optional(Schema.String),
  wakeUrl: Schema.optional(Schema.String),
  requireHumanPlanGate: Schema.optional(Schema.Boolean),
  maxReviewRounds: Schema.optional(Schema.Number),
  autoFallback: Schema.optional(Schema.Boolean),
});

const ModelSpec = Schema.Struct({
  instanceId: ProviderId,
  model: Schema.String,
  options: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String, value: Schema.String }))),
});

const ResolvedTarget = Schema.Struct({
  environmentId: Schema.NullOr(Schema.String),
  wakeUrl: Schema.NullOr(Schema.String),
  wakeTimeoutSec: Schema.Number,
});

const ResolvedPlan = Schema.Struct({
  mode: Schema.Literals(["feature", "fix", "light", "legacy"]),
  planner: ModelSpec,
  planReviewer: ModelSpec,
  builder: ModelSpec,
  codeReviewer: ModelSpec,
  target: ResolvedTarget,
  notes: Schema.Array(Schema.String),
});

const PlanResult = Schema.Struct({
  summary: Schema.String,
  planPath: Schema.String,
  workspacePath: Schema.String,
  risks: Schema.Array(Schema.String),
  openQuestions: Schema.Array(Schema.String),
});

const ReviewResult = Schema.Struct({
  verdict: Schema.Literals(["PASS", "CLEAN", "FINDINGS", "BLOCK"]),
  openP0: Schema.Number,
  openP1: Schema.Number,
  mustFix: Schema.Array(Schema.String),
  summary: Schema.String,
});

const BuildResult = Schema.Struct({
  status: Schema.Literals(["VERIFIED", "FAILED", "BLOCKED"]),
  testsRun: Schema.Array(Schema.String),
  changedFiles: Schema.Array(Schema.String),
  summary: Schema.String,
});

type ProviderName = "codex" | "antigravity" | "hermes" | "pi";

const PRIVATE_SUFFIXES = [".ts.net", ".local", ".lan"];

function isPrivateOrTailnetIp(raw: string): boolean {
  const ip = raw.trim().replace(/^\[|\]$/g, "");
  const kind = net.isIP(ip);
  if (kind === 4) {
    const parts = ip.split(".").map(Number);
    const [a, b] = parts;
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

function readDelegateConfig(): Record<string, unknown> {
  const filePath = path.join(os.homedir(), ".kelin", "delegate.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function asProvider(value: unknown): ProviderName | undefined {
  return value === "codex" || value === "antigravity" || value === "hermes" || value === "pi" ? value : undefined;
}

function resolveTarget(rawTarget: string | undefined, explicitWakeUrl: string | undefined, cfg: Record<string, unknown>) {
  const machines = cfg.machines && typeof cfg.machines === "object" && !Array.isArray(cfg.machines)
    ? (cfg.machines as Record<string, { environmentId?: string; wakeUrl?: string; wakeTimeoutSec?: number }>)
    : {};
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

function readCachedProvider(id: ProviderName): { status: string | null; defaultModel: string | null } {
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
    const models = Array.isArray(prov?.models) ? prov.models : [];
    const visible = models.filter((m: { slug?: unknown }) => typeof m?.slug === "string" && !hidden.has(m.slug));
    const def = visible.find((m: { isDefault?: boolean }) => m?.isDefault) ?? visible[0];
    return {
      status: typeof prov?.status === "string" ? prov.status : null,
      defaultModel: typeof def?.slug === "string" ? def.slug : null,
    };
  } catch {
    return { status: null, defaultModel: null };
  }
}

function pickProvider(
  wanted: ProviderName,
  explicitModel: string | undefined,
  reasoning: "high" | "xhigh" | undefined,
  autoFallback: boolean,
  notes: string[],
  avoid?: ProviderName,
) {
  const order: ProviderName[] = [wanted, "codex", "hermes", "antigravity", "pi"].filter(
    (p, i, arr) => arr.indexOf(p) === i,
  ) as ProviderName[];
  const preferredOrder = avoid ? [...order.filter((p) => p !== avoid), avoid] : order;

  for (const candidate of preferredOrder) {
    const cached = readCachedProvider(candidate);
    const chosenModel = candidate === wanted && explicitModel ? explicitModel : cached.defaultModel;
    if (cached.status === "ready" && chosenModel) {
      if (candidate !== wanted) {
        notes.push(`${wanted} not ready (${cached.status ?? "unknown"}), fell back to ${candidate} (${chosenModel})`);
      }
      const options =
        candidate === "codex" && reasoning
          ? [{ id: "reasoningEffort", value: reasoning }]
          : candidate === "hermes" && reasoning
            ? [{ id: "reasoning_effort", value: reasoning }]
            : undefined;
      return {
        instanceId: candidate,
        model: chosenModel,
        ...(options ? { options } : {}),
      };
    }
    if (!autoFallback) {
      throw new Error(
        `Provider "${wanted}" is not ready on this host (status=${cached.status ?? "missing"}). Sign in under Settings -> Providers or set autoFallback=true.`,
      );
    }
  }
  throw new Error("No ready T3 provider (codex / hermes / antigravity / pi) found on this host.");
}

function pickDistinct(primary: ProviderName, explicit?: ProviderName): ProviderName {
  if (explicit && explicit !== primary) return explicit;
  return primary !== "codex" ? "codex" : "hermes";
}

workflow(
  "kelin-orchestrate",
  {
    version: 1,
    concurrency: 1,
    payload: Payload,
    asks: {
      planGate: "Kelin Plan Gate",
      escalation: "Kelin Review Escalation",
      shipGate: "Kelin Ship Gate",
    },
  },
  Effect.fn(function* (payload) {
    const mode = payload.mode ?? "feature";
    const maxRounds = Math.max(1, Math.min(4, payload.maxReviewRounds ?? 2));
    const requireHumanPlanGate = payload.requireHumanPlanGate ?? true;
    const autoFallback = payload.autoFallback ?? true;

    yield* title(`kelin[${mode}]: ${payload.task.slice(0, 140)}`);
    yield* tags(["kelin-stack", mode]);

    const cfg = yield* step(
      "resolve-config",
      { returns: ResolvedPlan },
      Effect.try(() => {
        const notes: string[] = [];
        const raw = readDelegateConfig();
        const stages = (raw.stages && typeof raw.stages === "object" ? raw.stages : {}) as Record<string, { runner?: unknown; machine?: unknown }>;
        const roles = (raw.roles && typeof raw.roles === "object" ? raw.roles : {}) as Record<string, unknown>;

        const wantedPlanner = payload.planner ?? "hermes";
        const wantedBuilder = payload.builder ?? asProvider(stages.build?.runner) ?? "antigravity";
        const wantedPlanReviewer = payload.reviewer ?? asProvider(stages["plan-review"]?.runner) ?? asProvider(roles.critique) ?? "codex";
        const wantedCodeReviewer = payload.reviewer ?? asProvider(stages.review?.runner) ?? asProvider(roles.review) ?? "codex";

        const planner = pickProvider(wantedPlanner, payload.plannerModel, "high", autoFallback, notes);
        const planReviewer = pickProvider(
          pickDistinct(planner.instanceId, wantedPlanReviewer),
          payload.reviewerModel,
          "high",
          autoFallback,
          notes,
          planner.instanceId,
        );
        const builder = pickProvider(wantedBuilder, payload.builderModel, "high", autoFallback, notes);
        const codeReviewer = pickProvider(
          pickDistinct(builder.instanceId, wantedCodeReviewer),
          payload.reviewerModel,
          "xhigh",
          autoFallback,
          notes,
          builder.instanceId,
        );
        const stageMachine = typeof stages.build?.machine === "string" ? stages.build.machine : undefined;
        const target = resolveTarget(payload.targetEnvironment ?? stageMachine, payload.wakeUrl, raw);
        return { mode, planner, planReviewer, builder, codeReviewer, target, notes };
      }),
    );

    if (cfg.target.wakeUrl) {
      yield* step(
        "wake-target-machine",
        { returns: Schema.Struct({ ok: Schema.Boolean }) },
        Effect.tryPromise(async () => {
          await safeWake(cfg.target.wakeUrl!, cfg.target.wakeTimeoutSec);
          return { ok: true };
        }),
      );
    }

    const useRootWorkspace = payload.useRootWorkspace ?? true;
    const initialWorkspace = useRootWorkspace
      ? ({ type: "root" } as const)
      : ({
          type: "worktree",
          baseRef: payload.worktreeBase ?? "HEAD",
          startFromOrigin: Boolean(payload.worktreeBase?.startsWith("origin/")),
        } as const);

    const envOpt = cfg.target.environmentId ? { environment: cfg.target.environmentId } : {};

    const planStep = yield* agent("plan-and-map", {
      project: payload.project,
      ...envOpt,
      workspace: initialWorkspace,
      model: cfg.planner,
      runtimeMode: "auto",
      title: `kelin plan: ${payload.task.slice(0, 60)}`,
      timeout: "30 minutes",
      returns: PlanResult,
      brief: [
        `你正在执行 kelin-stack 工程编排的【规划阶段】（mode=${mode}）。`,
        `任务需求：${payload.task}`,
        ``,
        `严格要求：`,
        `1. 先读取仓库 AGENTS.md，按 kelin-mode 规范初始化或续接 .kelin/state.json（严禁手改 state.json 绕过门禁）；如在主工作树工作，先按一任务一分支规范切独立特性分支。`,
        `2. 只读盘点目标模块与改动边界，编写 .kelin/plan.md（含目标、非目标、涉及文件、验收断言、事前验尸风险）。`,
        `3. 本阶段严禁修改业务源码，只允许写 .kelin/ 下的计划与映射产物。`,
        `4. 完成后调用 t3_submit_output 返回结构化 JSON，其中 workspacePath 必须填当前工作区的绝对路径（pwd）。`,
      ].join("\n"),
    });

    const activeProject = useRootWorkspace ? payload.project : planStep.value.workspacePath.trim();
    if (!useRootWorkspace && !path.isAbsolute(activeProject)) {
      return yield* stop(`Planner returned invalid non-absolute workspacePath: ${planStep.value.workspacePath}`);
    }
    let approvedPlan = planStep.value;

    let planReview = yield* agent("plan-review-r1", {
      project: activeProject,
      ...envOpt,
      workspace: { type: "root" },
      model: cfg.planReviewer,
      interactionMode: "plan",
      runtimeMode: "auto",
      title: `kelin plan-review: ${payload.task.slice(0, 50)}`,
      timeout: "20 minutes",
      returns: ReviewResult,
      brief: [
        `你是独立只读计划复审员（kelin-plan / plan-review）。严禁修改任何业务文件。`,
        `任务需求：${payload.task}`,
        `工作区：${activeProject}`,
        `规划者（${cfg.planner.instanceId}）摘要：${approvedPlan.summary}`,
        `计划路径：${approvedPlan.planPath}`,
        `已知风险：${approvedPlan.risks.join("; ") || "无"}`,
        `待决策问题：${approvedPlan.openQuestions.join("; ") || "无"}`,
        ``,
        `只拦有证据的 P0/P1；纯风格归 P2/P3 放行。调用 t3_submit_output 返回 verdict (PASS/BLOCK)、openP0、openP1、mustFix、summary。`,
      ].join("\n"),
    });

    const needsHumanPlan =
      requireHumanPlanGate ||
      planReview.value.verdict === "BLOCK" ||
      planReview.value.openP0 > 0 ||
      planReview.value.openP1 > 0 ||
      approvedPlan.openQuestions.length > 0;

    if (needsHumanPlan) {
      const decision = yield* ask("approve-plan", {
        kind: "planGate",
        title: `审批 kelin 计划：${payload.task.slice(0, 80)}`,
        choices: ["Approve & Build", "Revise Plan Once", "Stop"],
        timeout: "24 hours",
        data: {
          mode,
          workspace: activeProject,
          providers: {
            planner: cfg.planner.instanceId,
            planReviewer: cfg.planReviewer.instanceId,
            builder: cfg.builder.instanceId,
            codeReviewer: cfg.codeReviewer.instanceId,
          },
          providerNotes: cfg.notes,
          planSummary: approvedPlan.summary,
          planPath: approvedPlan.planPath,
          openQuestions: approvedPlan.openQuestions,
          planReview: planReview.value,
        },
      });
      if (Option.isNone(decision) || decision.value.choice === "Stop") {
        return yield* stop("Plan rejected or timed out at human gate.");
      }
      if (decision.value.choice === "Revise Plan Once") {
        const revised = yield* agent("plan-revise", {
          thread: planStep.thread,
          timeout: "25 minutes",
          returns: PlanResult,
          brief: [
            `请按独立复审意见与人工备注修订 .kelin/plan.md（仍不改业务代码）：`,
            `复审必须修复项：${planReview.value.mustFix.join("; ") || "无"}`,
            `人工备注：${decision.value.reason ?? "无"}`,
            `完成后调用 t3_submit_output 返回更新后的计划摘要（workspacePath 保持 ${activeProject}）。`,
          ].join("\n"),
        });
        approvedPlan = revised.value;
        planReview = yield* agent("plan-review-r2", {
          project: activeProject,
          ...envOpt,
          workspace: { type: "root" },
          model: cfg.planReviewer,
          interactionMode: "plan",
          runtimeMode: "auto",
          title: `kelin plan-review #2: ${payload.task.slice(0, 50)}`,
          timeout: "20 minutes",
          returns: ReviewResult,
          brief: `复核工作区 ${activeProject} 修订后的计划（${approvedPlan.planPath}）：${approvedPlan.summary}。核对此前 P0/P1 是否关闭，调用 t3_submit_output 返回结论。`,
        });
        const confirm2 = yield* ask("approve-plan-r2", {
          kind: "planGate",
          title: `二轮确认计划：${payload.task.slice(0, 80)}`,
          choices: ["Approve & Build", "Stop"],
          timeout: "24 hours",
          data: { workspace: activeProject, revised: approvedPlan, planReview: planReview.value },
        });
        if (Option.isNone(confirm2) || confirm2.value.choice !== "Approve & Build") {
          return yield* stop("Plan not approved after revision.");
        }
      }
    }

    const sameBuilderSpec =
      cfg.builder.instanceId === cfg.planner.instanceId &&
      cfg.builder.model === cfg.planner.model &&
      JSON.stringify(cfg.builder.options ?? []) === JSON.stringify(cfg.planner.options ?? []);

    const buildStep = sameBuilderSpec
      ? yield* agent("build-and-verify", {
          thread: planStep.thread,
          timeout: "60 minutes",
          returns: BuildResult,
          brief: [
            `计划已获批，进入【实现与机器验收阶段】（kelin-correctness + kelin-verify）。`,
            `已批准计划（${approvedPlan.planPath}）：${approvedPlan.summary}`,
            `1. 按 .kelin/plan.md 推进 .kelin/state.json 到 build 并完成实现。`,
            `2. 实跑项目验证/测试命令，生成并核对 .kelin/verify.json 与 .kelin/acceptance.json（status=VERIFIED）。`,
            `3. 严禁提交真实商业数据或密钥，严禁推送或部署。`,
            `4. 调用 t3_submit_output 返回 status / testsRun / changedFiles / summary。`,
          ].join("\n"),
        })
      : yield* agent("build-and-verify", {
          project: activeProject,
          ...envOpt,
          workspace: { type: "root" },
          model: cfg.builder,
          runtimeMode: "auto",
          title: `kelin build (${cfg.builder.instanceId}): ${payload.task.slice(0, 50)}`,
          timeout: "60 minutes",
          returns: BuildResult,
          brief: [
            `你正在执行 kelin-stack【实现与机器验收阶段】（builder=${cfg.builder.instanceId}，工作区=${activeProject}）。`,
            `任务需求：${payload.task}`,
            `已批准计划摘要（${approvedPlan.planPath}）：${approvedPlan.summary}`,
            `复审建议：${planReview.value.summary}`,
            ``,
            `严格要求：`,
            `1. 先读取 AGENTS.md 与 .kelin/plan.md，按 kelin-correctness 完成实现。`,
            `2. 实跑项目验证与测试命令，落盘 .kelin/verify.json 与 .kelin/acceptance.json（VERIFIED）。`,
            `3. 严禁提交真实商业数据/密钥，严禁自动推送/合并/部署。`,
            `4. 调用 t3_submit_output 返回 status / testsRun / changedFiles / summary。`,
          ].join("\n"),
        });

    if (buildStep.value.status !== "VERIFIED") {
      return yield* stop(`Build/verify ended with status=${buildStep.value.status}: ${buildStep.value.summary}`);
    }

    let latestBuild = buildStep.value;
    let latestReview: {
      verdict: "PASS" | "CLEAN" | "FINDINGS" | "BLOCK";
      openP0: number;
      openP1: number;
      mustFix: readonly string[];
      summary: string;
    } = { verdict: "CLEAN", openP0: 0, openP1: 0, mustFix: [], summary: "Skipped" };

    for (let round = 1; round <= maxRounds; round++) {
      const reviewStep = yield* agent(`code-review-r${round}`, {
        project: activeProject,
        ...envOpt,
        workspace: { type: "root" },
        model: cfg.codeReviewer,
        interactionMode: "plan",
        runtimeMode: "auto",
        title: `kelin review #${round} (${cfg.codeReviewer.instanceId})`,
        timeout: "25 minutes",
        returns: ReviewResult,
        brief: [
          `你是独立代码审查员（kelin-review 第 ${round}/${maxRounds} 轮，只读不改业务代码）。`,
          `工作区：${activeProject}`,
          `任务需求：${payload.task}`,
          `改动文件：${latestBuild.changedFiles.join(", ") || "见 git status/diff"}`,
          `已跑测试：${latestBuild.testsRun.join("; ") || "见 .kelin/acceptance.json"}`,
          `实现摘要：${latestBuild.summary}`,
          ``,
          `请核对实际代码改动与 .kelin/acceptance.json 工作树指纹：仅拦有可达触发与证据的 P0/P1；纯风格/假设归 P2/P3 放行。`,
          `无 P0/P1 返回 verdict="CLEAN"，否则 verdict="FINDINGS" 并列出 mustFix。调用 t3_submit_output 提交。`,
        ].join("\n"),
      });

      latestReview = reviewStep.value;
      const clean =
        (latestReview.verdict === "CLEAN" || latestReview.verdict === "PASS") &&
        latestReview.openP0 === 0 &&
        latestReview.openP1 === 0;
      if (clean) break;

      if (round < maxRounds) {
        const fixStep = yield* agent(`fix-r${round}`, {
          thread: buildStep.thread,
          timeout: "45 minutes",
          returns: BuildResult,
          brief: [
            `独立审查第 ${round} 轮发现必须修复项（P0=${latestReview.openP0}, P1=${latestReview.openP1}）：`,
            ...latestReview.mustFix.map((m, i) => `${i + 1}. ${m}`),
            ``,
            `请核实每条后针对性修复，重跑验证更新 .kelin/acceptance.json（VERIFIED），再调用 t3_submit_output 返回最新结果。`,
          ].join("\n"),
        });
        latestBuild = fixStep.value;
        if (latestBuild.status !== "VERIFIED") {
          return yield* stop(`Fix round ${round} failed verification: ${latestBuild.summary}`);
        }
      } else {
        const esc = yield* ask("review-escalation", {
          kind: "escalation",
          title: `kelin 审查达上限（${maxRounds} 轮）未收敛：请拍板`,
          choices: ["Continue to Ship Gate", "Stop for Manual Takeover"],
          timeout: "24 hours",
          data: { latestBuild, latestReview },
        });
        if (Option.isNone(esc) || esc.value.choice !== "Continue to Ship Gate") {
          return yield* stop("Stopped at kelin-review stop-loss escalation.");
        }
      }
    }

    const shipAnswer = yield* ask("ship-gate", {
      kind: "shipGate",
      title: `kelin 交付确认：${payload.task.slice(0, 75)}`,
      choices: ["Keep Branch Ready (Done)", "Run Preflight & Open Draft PR (No Merge)"],
      timeout: "48 hours",
      data: {
        mode,
        buildThread: buildStep.thread,
        providers: {
          planner: cfg.planner.instanceId,
          planReviewer: cfg.planReviewer.instanceId,
          builder: cfg.builder.instanceId,
          codeReviewer: cfg.codeReviewer.instanceId,
        },
        build: latestBuild,
        review: latestReview,
      },
    });

    if (Option.isSome(shipAnswer) && shipAnswer.value.choice === "Run Preflight & Open Draft PR (No Merge)") {
      yield* agent("ship-draft-pr", {
        thread: buildStep.thread,
        timeout: "20 minutes",
        brief: [
          `请按 kelin-ship 流程运行 preflight.mjs --strict-gates（确认无真实数据/密钥泄漏、验收指纹有效）。`,
          `如预检通过，提交任务分支并创建 Draft PR；严禁 merge、严禁 force push、严禁部署上线。`,
        ].join("\n"),
      });
    }

    return {
      mode,
      buildThread: buildStep.thread,
      reviewVerdict: latestReview.verdict,
      changedFiles: latestBuild.changedFiles,
      summary: latestBuild.summary,
    };
  }),
);
