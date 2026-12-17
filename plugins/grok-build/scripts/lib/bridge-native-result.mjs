// Source overlay for the verified upstream bridge snapshot. Exact anchors
// make a changed upstream implementation require an explicit review.
function replaceOnce(source, original, replacement, file) {
  const start = source.indexOf(original);
  if (start < 0 || source.indexOf(original, start + original.length) >= 0) {
    throw new Error(`Cannot apply Grok native-result fix to ${file}: upstream code changed.`);
  }
  return source.slice(0, start) + replacement + source.slice(start + original.length);
}

export function classifyNativeTurn(stdout, code, signal, jsonSchema) {
  let receipt;
  try {
    receipt = JSON.parse(stdout);
  } catch {
    // Plain narration, a truncated response or empty stdout is not a receipt.
  }
  const stop = receipt?.stopReason;
  if (receipt?.type === "result" && stop === "cancelled") {
    return { status: 130, finalMessage: "", diagnostic: "Grok cancelled the native turn." };
  }
  if (code !== 0 || signal) {
    const diagnostic = signal
      ? `Grok was terminated by ${signal}.`
      : `Grok exited with status ${code ?? "unknown"}.`;
    return { status: Number.isInteger(code) && code > 0 ? code : 1, finalMessage: "", diagnostic };
  }
  if (receipt?.type !== "result" || receipt.subtype !== "success" ||
      receipt.is_error !== false || stop !== "end_turn") {
    const reason = typeof stop === "string" && /^[a-z_]+$/.test(stop) ? ` (${stop})` : "";
    return { status: 1, finalMessage: "", diagnostic: `Grok did not report a completed native turn${reason}.` };
  }

  const structured = receipt.structured_output ?? receipt.structuredOutput ?? receipt.result;
  const finalMessage = jsonSchema && structured && typeof structured === "object"
    ? JSON.stringify(structured)
    : [receipt.text, receipt.result].find((value) => typeof value === "string" && value.trim())?.trimEnd();
  if (!finalMessage) {
    return { status: 1, finalMessage: "", diagnostic: "Grok completed the native turn without a final answer." };
  }
  return { status: 0, finalMessage, diagnostic: "" };
}

export function patchHeadlessBridge(source) {
  const file = "scripts/lib/grok.mjs";
  let next = replaceOnce(
    source,
    "export function runHeadlessAgent(cwd, options = {}) {",
    `export ${classifyNativeTurn.toString()}\n\nexport function runHeadlessAgent(cwd, options = {}) {`,
    file
  );
  next = replaceOnce(
    next,
    "const args = buildHeadlessArgs(prompt, {\n    ...options,\n",
    'const args = buildHeadlessArgs(prompt, {\n    ...options,\n    outputFormat: "json",\n',
    file
  );
  next = replaceOnce(
    next,
    "const status = code ?? (signal ? 1 : 0);",
    "const { status, finalMessage, diagnostic } = classifyNativeTurn(stdout, code, signal, options.jsonSchema);",
    file
  );
  next = replaceOnce(
    next,
    'status === 0 ? "Grok finished." : `Grok exited with status ${status}.`,\n        status === 0 ? "finalizing" : "failed",',
    'status === 0 ? "Grok finished." : diagnostic,\n        status === 0 ? "finalizing" : status === 130 ? "cancelled" : "failed",',
    file
  );
  next = replaceOnce(
    next,
    "        stdout,\n        stderr,\n        sessionId,",
    '        stdout: finalMessage,\n        stderr: [stderr.trimEnd(), diagnostic].filter(Boolean).join("\\n"),\n        sessionId,',
    file
  );
  return replaceOnce(next, "finalMessage: stdout.trimEnd(),", "finalMessage,", file);
}

export function patchTrackedBridge(source) {
  const file = "scripts/lib/tracked-jobs.mjs";
  const next = replaceOnce(
    source,
    'const completionStatus = execution.exitStatus === 0 ? "completed" : "failed";',
    'const completionStatus = execution.exitStatus === 0\n      ? "completed"\n      : execution.exitStatus === 130 ? "cancelled" : "failed";',
    file
  );
  return replaceOnce(
    next,
    'phase: completionStatus === "completed" ? "done" : "failed",',
    'phase: completionStatus === "completed" ? "done" : completionStatus,',
    file
  );
}
