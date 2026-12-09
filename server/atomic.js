import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as setTimeout$1 } from "node:timers/promises";
var WINDOWS_TRANSIENT_RENAME_ERRORS = /* @__PURE__ */ new Set(["EACCES", "EBUSY", "EPERM"]);
var WINDOWS_RENAME_RETRY_INITIAL_MS = 20;
var WINDOWS_RENAME_RETRY_MAX_MS = 200;
var WINDOWS_RENAME_RETRY_LIMIT = 8;
function isTransientWindowsRenameError(error62) {
  if (process.platform !== "win32") return false;
  return WINDOWS_TRANSIENT_RENAME_ERRORS.has(error62?.code ?? "");
}
async function renameAtomicTemp(temp, filename) {
  let delay = WINDOWS_RENAME_RETRY_INITIAL_MS;
  for (let retries = 0; ; retries += 1) {
    try {
      await rename(temp, filename);
      return;
    } catch (error62) {
      if (!isTransientWindowsRenameError(error62)) throw error62;
      if (retries >= WINDOWS_RENAME_RETRY_LIMIT) throw error62;
    }
    await new Promise((resolve2) => setTimeout(resolve2, delay));
    delay = Math.min(delay * 2, WINDOWS_RENAME_RETRY_MAX_MS);
  }
}
async function writeFileAtomic(filename, content, options) {
  await mkdir(dirname(filename), {
    recursive: true,
    ...(options.dirMode === void 0 ? {} : { mode: options.dirMode }),
  });
  const temp = `${filename}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temp, content, {
      mode: options.mode,
      flag: "wx",
    });
    await renameAtomicTemp(temp, filename);
  } catch (error62) {
    await rm(temp, { force: true });
    throw error62;
  }
}
async function isLockContention(error62, lockPath) {
  const code = error62?.code;
  if (code === "EEXIST") return true;
  if (code !== "EPERM") return false;
  try {
    await lstat(lockPath);
    return true;
  } catch {
    return false;
  }
}
function holderExited(record2) {
  if (!/^\d+\n$/.test(record2)) return false;
  const pid = Number(record2.trim());
  if (pid === 0 || pid > 2147483647) return false;
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error62) {
    return error62.code === "ESRCH";
  }
}
async function readLockRecord(lockPath) {
  try {
    return await readFile(lockPath, "utf8");
  } catch (error62) {
    return;
  }
}
async function takeOverExitedLock(lockPath) {
  const record2 = await readLockRecord(lockPath);
  if (record2 === void 0 || !holderExited(record2)) return false;
  const claim2 = `${lockPath}.takeover-${createHash("sha256").update(record2).digest("hex").slice(0, 16)}`;
  try {
    await writeFile(
      claim2,
      `${process.pid}
`,
      {
        mode: 384,
        flag: "wx",
      },
    );
  } catch (error62) {
    const code = error62.code;
    if (code === "EEXIST" || code === "EPERM") return false;
    throw error62;
  }
  try {
    if ((await readLockRecord(lockPath)) !== record2 || !holderExited(record2)) return false;
    try {
      await rm(lockPath, { force: true });
    } catch (error62) {
      return false;
    }
    return true;
  } finally {
    await rm(claim2, { force: true }).catch((error62) => {});
  }
}
var LOCK_RETRY_INITIAL_MS = 20;
var LOCK_RETRY_MAX_MS = 200;
var DEFAULT_LOCK_WAIT_MS = 2e3;
async function withFileLock(filename, operation, options) {
  const lockPath = `${filename}.lock`;
  const deadline = Date.now() + (options?.waitMs ?? DEFAULT_LOCK_WAIT_MS);
  let delay = LOCK_RETRY_INITIAL_MS;
  let retriedUnconfirmedPermissionError = false;
  for (;;) {
    options?.signal?.throwIfAborted();
    try {
      await writeFile(
        lockPath,
        `${process.pid}
`,
        {
          mode: 384,
          flag: "wx",
        },
      );
      break;
    } catch (error62) {
      if (!(await isLockContention(error62, lockPath))) {
        if (
          process.platform !== "win32" ||
          error62?.code !== "EPERM" ||
          retriedUnconfirmedPermissionError
        )
          throw error62;
        retriedUnconfirmedPermissionError = true;
      } else if (await takeOverExitedLock(lockPath)) continue;
    }
    if (Date.now() >= deadline)
      throw new Error(`atomic-write: timed out waiting for the writer lock at ${lockPath}`);
    await setTimeout$1(delay, void 0, { signal: options?.signal });
    delay = Math.min(delay * 2, LOCK_RETRY_MAX_MS);
  }
  try {
    options?.signal?.throwIfAborted();
    return await operation();
  } finally {
    await rm(lockPath, { force: true });
  }
}
export { writeFileAtomic, withFileLock };
