import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyNativeTurn,
  patchHeadlessBridge,
  patchTrackedBridge
} from "../plugins/grok-build/scripts/lib/bridge-native-result.mjs";

const answer = "The final answer.";
const success = {
  type: "result",
  subtype: "success",
  is_error: false,
  stopReason: "end_turn",
  text: answer,
  result: answer
};
const cancelled = {
  ...success,
  subtype: "error",
  is_error: true,
  stopReason: "cancelled",
  text: "I will check the source.",
  result: "I will check the source."
};

// Minimal excerpts of the upstream process-close and job-status paths. The
// overlay must actually wire the native classifier into both paths.
const headlessSource = `
function buildHeadlessArgs(prompt, options) {
  return [prompt, "--output-format", options.outputFormat];
}
function emitProgress() {}
export function runHeadlessAgent(cwd, options = {}) {
  const prompt = options.prompt;
  const args = buildHeadlessArgs(prompt, {
    ...options,
    cwd,
  });
  const sessionId = "fixture";
  const { code, signal, stdout, stderr } = options;
  const status = code ?? (signal ? 1 : 0);
  emitProgress(
        options.onProgress,
        status === 0 ? "Grok finished." : \`Grok exited with status \${status}.\`,
        status === 0 ? "finalizing" : "failed",
  );
  return {
        status,
        stdout,
        stderr,
        sessionId,
        finalMessage: stdout.trimEnd(),
        args,
  };
}
`;

const trackedSource = `
export function markJob(execution) {
    const completionStatus = execution.exitStatus === 0 ? "completed" : "failed";
    return {
      status: completionStatus,
      phase: completionStatus === "completed" ? "done" : "failed",
    };
}
`;

function importFixture(source) {
  return import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
}

test("authenticated CLI receipt shape preserves a genuine final answer", () => {
  assert.deepEqual(classifyNativeTurn(JSON.stringify(success), 0, null), {
    status: 0, finalMessage: answer, diagnostic: ""
  });
  const structured = { verdict: "approve", findings: [] };
  const result = classifyNativeTurn(
    JSON.stringify({ ...success, structured_output: structured }), 0, null, {}
  );
  assert.deepEqual(JSON.parse(result.finalMessage), structured);
});

test("zero exit status cannot hide missing, cancelled, unsuccessful or empty native results", () => {
  assert.equal(classifyNativeTurn(JSON.stringify(cancelled), 0, null).status, 130);
  for (const stdout of [
    "",
    "I will investigate.",
    '{"type":"result"',
    JSON.stringify({ ...success, stopReason: "max_turns" }),
    JSON.stringify({ ...success, stopReason: undefined }),
    JSON.stringify({ ...success, is_error: true }),
    JSON.stringify({ ...success, text: "", result: "" })
  ]) {
    const result = classifyNativeTurn(stdout, 0, null);
    assert.equal(result.status, 1);
    assert.equal(result.finalMessage, "");
  }
  assert.equal(classifyNativeTurn(JSON.stringify(success), 2, null).status, 2);
  assert.equal(classifyNativeTurn(JSON.stringify(success), null, "SIGINT").status, 1);
});

test("bridge overlay selects JSON and carries native outcomes to job status", async () => {
  const { runHeadlessAgent } = await importFixture(patchHeadlessBridge(headlessSource));
  const { markJob } = await importFixture(patchTrackedBridge(trackedSource));
  for (const [receipt, status, phase, expectedAnswer] of [
    [cancelled, "cancelled", "cancelled", ""],
    [success, "completed", "done", answer],
    [{ ...success, stopReason: "max_turns" }, "failed", "failed", ""]
  ]) {
    const result = runHeadlessAgent(".", {
      code: 0, signal: null, stdout: JSON.stringify(receipt), stderr: "",
      outputFormat: "plain", prompt: "Read-only check"
    });
    assert.deepEqual(result.args.slice(-2), ["--output-format", "json"]);
    assert.equal(result.finalMessage, expectedAnswer);
    assert.deepEqual(markJob({ exitStatus: result.status }), { status, phase });
  }
});

test("changed upstream anchors cannot silently restore exit-code-only completion", () => {
  assert.throws(() => patchHeadlessBridge(headlessSource.replace("code ??", "code ||")), /upstream code changed/);
  assert.throws(() => patchTrackedBridge(trackedSource.replace('phase: completionStatus', 'step: completionStatus')), /upstream code changed/);
  assert.throws(() => patchTrackedBridge(trackedSource + trackedSource), /upstream code changed/);
});
