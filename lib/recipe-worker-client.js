import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";

const IDLE_CLOSE_MS = 45_000;

export function createRecipeWorker({ appDir, recipesDir, logger = null }) {
  let child = null;
  let nextId = 1;
  let stdout = "";
  let stderr = "";
  let idleTimer = null;
  const pending = new Map();

  function sandboxed() {
    return typeof process.permission === "object" && process.permission !== null;
  }

  function rejectAll(message) {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error(message));
    }
    pending.clear();
  }

  function ensureChild() {
    if (child && !child.killed) return child;
    const args = ["--no-warnings"];
    if (sandboxed()) {
      args.push(`--allow-fs-read=${appDir}`);
      args.push(`--allow-fs-read=${recipesDir}`);
    }
    args.push(path.join(appDir, "lib", "recipe-worker.mjs"), recipesDir);
    child = spawn(process.execPath, args, {
      windowsHide: true,
      cwd: os.tmpdir(),
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      let at;
      while ((at = stdout.indexOf("\n")) !== -1) {
        const line = stdout.slice(0, at).trim();
        stdout = stdout.slice(at + 1);
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        const entry = pending.get(message.id);
        if (!entry) continue;
        clearTimeout(entry.timer);
        pending.delete(message.id);
        if (message.ok) entry.resolve(message.result);
        else entry.reject(new Error(message.error || "配方读取失败"));
        armIdleClose();
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 12000) stderr = stderr.slice(-12000);
      if (logger) logger.warn(`recipe worker: ${String(chunk).trim().slice(0, 500)}`).catch?.(() => {});
    });
    child.once("error", (error) => {
      rejectAll(`配方读取进程启动失败:${error.message}`);
      child = null;
    });
    child.once("exit", (code, signal) => {
      rejectAll(`配方读取进程已退出(${signal || code || "unknown"})${stderr ? `:${stderr.slice(-500)}` : ""}`);
      child = null;
      stderr = "";
    });
    return child;
  }

  function request(action, payload = {}, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      clearIdleClose();
      const worker = ensureChild();
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        armIdleClose();
        reject(new Error(`配方读取超时:${action}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      worker.stdin.write(`${JSON.stringify({ id, action, payload })}\n`);
    });
  }

  function close() {
    clearIdleClose();
    if (child && !child.killed) {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
    child = null;
    rejectAll("配方读取进程已关闭");
  }

  function clearIdleClose() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
  }

  function armIdleClose() {
    clearIdleClose();
    if (pending.size > 0) return;
    idleTimer = setTimeout(() => {
      if (pending.size === 0) close();
    }, IDLE_CLOSE_MS);
    idleTimer.unref?.();
  }

  process.once("exit", close);
  process.once("SIGTERM", close);
  process.once("SIGINT", close);

  return { request, close };
}
