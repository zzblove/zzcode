"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const { promisify } = require("node:util");

const RETRY_DELAYS_MS = [
  250, 500, 750, 1000, 1500, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000,
];
const RETRYABLE_CODES = new Set(["EBUSY", "EPERM", "EACCES", "UNKNOWN"]);
const STAGE_MARKER = "t3code-desktop-win-stage-";

function isRetryable(err, targetPath) {
  return (
    Boolean(err) &&
    RETRYABLE_CODES.has(err.code) &&
    typeof targetPath === "string" &&
    targetPath.includes(STAGE_MARKER)
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logRetry(op, targetPath, err, attempt, delayMs) {
  process.stderr.write(
    `[retry-ebusy-fs] ${op} (${err.code}) on ${targetPath}; retrying #${attempt + 1} in ${delayMs}ms\n`,
  );
}

function wrapAsync(opName, original, targetPathsForArgs) {
  return async function wrappedAsync(...args) {
    const targets = targetPathsForArgs(args);
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await original.apply(this, args);
      } catch (err) {
        const matchedTarget = targets.find((target) => isRetryable(err, target));
        if (matchedTarget === undefined || attempt >= RETRY_DELAYS_MS.length) {
          throw err;
        }
        const delayMs = RETRY_DELAYS_MS[attempt];
        logRetry(opName, matchedTarget, err, attempt, delayMs);
        await sleep(delayMs);
      }
    }
  };
}

const origFspReadFile = fsp.readFile.bind(fsp);
const origFspOpen = fsp.open.bind(fsp);
const origFspWriteFile = fsp.writeFile.bind(fsp);
const origFspRename = fsp.rename.bind(fsp);
const origFspUnlink = fsp.unlink.bind(fsp);
const origFspRm = fsp.rm.bind(fsp);

fsp.readFile = wrapAsync("fsp.readFile", origFspReadFile, (args) => [args[0]]);
fsp.open = wrapAsync("fsp.open", origFspOpen, (args) => [args[0]]);
fsp.writeFile = wrapAsync("fsp.writeFile", origFspWriteFile, (args) => [args[0]]);
fsp.rename = wrapAsync("fsp.rename", origFspRename, (args) => [args[0], args[1]]);
fsp.unlink = wrapAsync("fsp.unlink", origFspUnlink, (args) => [args[0]]);
fsp.rm = wrapAsync("fsp.rm", origFspRm, (args) => [args[0]]);

const origFsWriteFile = fs.writeFile.bind(fs);

function wrappedFsWriteFile(...args) {
  const callback = args.length > 0 ? args[args.length - 1] : undefined;
  if (typeof callback !== "function") {
    return origFsWriteFile(...args);
  }

  const targetPath = args[0];
  const baseArgs = args.slice(0, -1);

  const attemptWrite = (attempt) => {
    origFsWriteFile(...baseArgs, (err, ...rest) => {
      if (isRetryable(err, targetPath) && attempt < RETRY_DELAYS_MS.length) {
        const delayMs = RETRY_DELAYS_MS[attempt];
        logRetry("fs.writeFile", targetPath, err, attempt, delayMs);
        setTimeout(() => attemptWrite(attempt + 1), delayMs);
        return;
      }
      callback(err, ...rest);
    });
  };

  attemptWrite(0);
}

if (typeof origFsWriteFile[promisify.custom] === "function") {
  wrappedFsWriteFile[promisify.custom] = wrapAsync(
    "fs.writeFile.promisify",
    origFsWriteFile[promisify.custom].bind(fs),
    (args) => [args[0]],
  );
}

fs.writeFile = wrappedFsWriteFile;
