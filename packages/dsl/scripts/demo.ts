/**
 * Walkthrough of what the Workflow DSL does today (Phases 0–2). No crawling yet: the executor arrives in Phase 4.
 * Run: npm run demo -w @webcrawler/dsl
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  applyWorkflowPatch,
  checkWorkflow,
  classifyPatch,
  exportToRecorder,
  formatIssues,
  importFromRecorder,
  validateWorkflow,
  type Workflow,
  type PatchOperation,
} from "../src/index.js";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url), "utf8"));
const heading = (s: string) => console.log(`\n━━ ${s} ${"━".repeat(Math.max(0, 70 - s.length))}`);
const indent = (s: string) => s.replace(/^/gm, "   ");

// 1 ── A business user's recording, straight from Chrome DevTools Recorder.
heading("1. Import a plain Chrome DevTools recording");
const imported = importFromRecorder(fixture("devtools-recording.json"), {
  flowId: "recorded-demo",
  source: { country: "GB", name: "Example Exchange", url: "https://example.test/markets" },
  target: { schema: "filings", fields: [{ name: "document_url", type: "url", required: true }], dedupeKey: "document_url", newestFirst: false },
});
if (!imported.ok) throw new Error(formatIssues(imported.issues));
for (const s of imported.workflow.strategies[0]!.steps) console.log(`   ${s.id.padEnd(18)} ${s.type}`);
console.log("   → structurally valid, but not runnable yet:");
console.log(indent(formatIssues(checkWorkflow(imported.workflow))));
console.log("   (the annotation overlay in Phase 6 adds the list loop + fields that fix this)");

// 2 ── The fully annotated Workflow: API strategy first, UI fallback.
heading("2. Validate the annotated filings flow");
const result = validateWorkflow(fixture("filings.flow.json"));
if (!result.ok) throw new Error(formatIssues(result.issues));
const workflow: Workflow = result.workflow;
for (const s of workflow.strategies) {
  console.log(`   strategy "${s.id}" (${s.kind}): ${s.steps.map((x) => x.type).join(" → ")}`);
}
console.log("   ✓ valid");

// 3 ── What an LLM mistake looks like.
heading("3. Catch a broken workflow (as an LLM might produce)");
const broken = structuredClone(workflow) as unknown as { strategies: { steps: Record<string, unknown>[] }[] };
broken.strategies[1]!.steps[2]!.mode = "http"; // a click cannot run without a browser
const loop = (broken.strategies[1]!.steps[4] as { steps: { steps: { fields?: { field: string }[] }[] }[] }).steps[0]!;
loop.steps[0]!.fields![3]!.field = "extra_info.sector"; // not declared in target.fields
const brokenResult = validateWorkflow(broken);
console.log(indent(brokenResult.ok ? "unexpectedly valid" : formatIssues(brokenResult.issues)));

// 4 ── Self-healing patches and the promotion rule.
heading("4. Heal patches: auto-promote vs needs approval");
const patches: Record<string, PatchOperation[]> = {
  "site renamed the tile's test id": [
    { op: "add", path: "/strategies/1/steps/2/selectors/0", value: ["[data-qa=filings-card]"] },
    { op: "replace", path: "/strategies/1/steps/2/fingerprint/attributes", value: { "data-qa": "filings-card" } },
  ],
  "site added a cookie banner step": [
    {
      op: "add",
      path: "/strategies/1/steps/1",
      value: { id: "accept-cookies", type: "click", selectors: [["aria/Reject all"]], offsetX: 5, offsetY: 5 },
    },
  ],
  "patch tries to bump the version": [{ op: "replace", path: "/version", value: 2 }],
};
for (const [label, ops] of Object.entries(patches)) {
  const applied = applyWorkflowPatch(workflow, ops);
  const verdict = !applied.ok
    ? `rejected: ${applied.issues[0]!.message}`
    : classifyPatch(ops) === "locator"
      ? "valid, locator-only → auto-promote"
      : "valid, structural → needs human approval";
  console.log(`   ${label.padEnd(34)} ${verdict}`);
}

// 5 ── Back to DevTools for inspection.
heading("5. Export for Chrome DevTools Recorder");
const outDir = new URL("../demo-out/", import.meta.url);
mkdirSync(outDir, { recursive: true });
const exported = exportToRecorder(workflow);
writeFileSync(new URL("filings.devtools-recorder.json", outDir), JSON.stringify(exported, null, 2) + "\n");
console.log(`   ${exported.steps.length} Recorder steps written to packages/dsl/demo-out/filings.devtools-recorder.json`);
console.log(`   navigate timeout 60000 ms exported as ${exported.steps.find((s) => s.type === "navigate")?.timeout} ms (Recorder cap)`);
const back = importFromRecorder(exported);
console.log(`   re-import identical to original: ${back.ok && JSON.stringify(back.workflow) === JSON.stringify(workflow) ? "yes" : "NO"}`);
