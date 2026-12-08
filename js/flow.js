// Install and restore flows. All I/O goes through the injected `deps` and `ui` objects,
// so every path can be driven by fakes in tests.
//
// ui interface:
//   ui.show(stepName, details)            steps: "firmware", "connect", "connecting", "hold", "release",
//                                         "prepare", "backup", "save-backup", "writing", "finishing",
//                                         "done", "error"
//   ui.progress(done, total, label)
//   ui.cue("hold" | "release" | "done" | "error")
//   ui.saveBackup(fileName, bytes, sha256Hex)
//   await ui.confirmBackupSaved()         resolves when the user confirms the backup is saved
//
// deps interface (see defaultDeps): fetchFirmware, requestPort, openLoader, holdPower,
//   isButtonHeld, waitForButtonRelease, waitForPuck, safeDisconnect, resetToApp, setLatchHold,
//   prepareFlash, readFlashVerified, writeImagesVerified, sha256Hex, sleep.
import {
  BUTTON_RELEASE_TIMEOUT_MS, BUTTON_SETTLE_MS, CH340_VID, DEVICES, deviceForBackupSize,
  PUCK_SETTLE_MS, PUCK_WAIT_TIMEOUT_MS,
} from "./constants.js";
import {
  holdPower, isButtonHeld, openLoader, prepareFlash, resetToApp, safeDisconnect, setLatchHold,
  waitForButtonRelease, waitForPuck,
} from "./device.js";
import { readFlashVerified, writeImagesVerified } from "./flashio.js";
import { sha256Hex } from "./hash.js";
import { backupFileName, checkBackup, fetchFirmware, planInstall } from "./images.js";
import { sleep } from "./transport.js";

/**
 * Real dependencies for use in a browser.
 * @param {{serial: object, requestPort: () => Promise<object>, fetch?: Function, baseUrl?: string}} options
 *   `requestPort` is supplied by the UI (navigator.serial.requestPort with the 303a:1001 filter,
 *   called from the Connect click).
 * @returns {object} deps
 */
export function defaultDeps({ serial, requestPort, fetch = globalThis.fetch?.bind(globalThis), baseUrl }) {
  return {
    // Each device's firmware lives in its own folder (DEVICES[...].firmwareDir).
    fetchFirmware: (device = DEVICES.puck) => fetchFirmware(fetch, baseUrl ?? device.firmwareDir, device),
    requestPort,
    portInfo: (port) => (typeof port?.getInfo === "function" ? port.getInfo() : {}),
    openLoader,
    holdPower,
    isButtonHeld,
    waitForButtonRelease,
    waitForPuck: ({ timeoutMs, signal }) => waitForPuck({ serial, timeoutMs, signal }),
    safeDisconnect,
    resetToApp,
    setLatchHold,
    prepareFlash,
    readFlashVerified,
    writeImagesVerified,
    sha256Hex,
    sleep,
  };
}

/**
 * Connect to the puck and take over the power latch.
 * @param {object} port a Web Serial port the user granted
 * @param {{ui: object, deps: object, signal?: AbortSignal, session?: {conn: object|null}}} options
 *   `session.conn` is set as soon as a loader is open, so callers can clean up after a failure.
 * @returns {Promise<{runningOpenPuck: boolean, loader: object, transport: object}>}
 */
export async function connectPuck(port, { ui, deps, signal, session = { conn: null } }) {
  ui.show("connecting", {});
  let first = null;
  try {
    first = await deps.openLoader(port);
  } catch (_) {
    first = null; // the puck switched off during the reset (the original software does this)
  }
  if (first) {
    session.conn = first;
    await deps.holdPower(first.loader);
    if (await deps.isButtonHeld(first.loader)) {
      ui.show("release", {});
      ui.cue("release");
      await deps.waitForButtonRelease(first.loader, { timeoutMs: BUTTON_RELEASE_TIMEOUT_MS, signal });
    }
    return { runningOpenPuck: true, ...first };
  }

  ui.show("hold", {});
  ui.cue("hold");
  const newPort = await deps.waitForPuck({ timeoutMs: PUCK_WAIT_TIMEOUT_MS, signal });
  await deps.sleep(PUCK_SETTLE_MS, signal);
  const second = await deps.openLoader(newPort);
  session.conn = second;
  await deps.holdPower(second.loader);
  ui.show("release", {});
  ui.cue("release");
  await deps.waitForButtonRelease(second.loader, { timeoutMs: BUTTON_RELEASE_TIMEOUT_MS, signal });
  await deps.sleep(BUTTON_SETTLE_MS, signal);
  return { runningOpenPuck: false, ...second };
}

/**
 * Ask for a port until the user picks one that can be the device. Picking the
 * knob's CH340 side (its second chip: the USB-C plug is the wrong way round)
 * shows the Connect screen again with a flip-the-plug message.
 * @returns {Promise<object>} the chosen port
 */
async function pickPort({ ui, deps, device, details = {} }) {
  for (;;) {
    const port = await deps.requestPort();
    const info = deps.portInfo ? deps.portInfo(port) : {};
    if (info?.usbVendorId !== CH340_VID) return port;
    ui.show("connect", { ...details, ...(device.twoChips ? { flip: true } : { notThisDevice: true }) });
  }
}

/**
 * Connect to a device without a power latch (the Waveshare boards): one connect,
 * no button to hold.
 */
export async function connectPlain(port, { ui, deps, session = { conn: null }, device }) {
  ui.show("connecting", {});
  let conn;
  try {
    conn = await deps.openLoader(port);
  } catch (e) {
    throw new Error(`Couldn't talk to the ${device.word} (${e && e.message ? e.message : e}). ` +
      (device.twoChips ? "Unplug it, turn the USB-C plug over at the knob, and try again."
        : "Unplug it, hold its BOOT button while you plug it back in, and try again.") +
      " Nothing was written.");
  }
  session.conn = conn;
  return { runningOpenPuck: true, ...conn };
}

function connectDevice(port, { ui, deps, signal, session, device }) {
  return device.hasLatch
    ? connectPuck(port, { ui, deps, signal, session })
    : connectPlain(port, { ui, deps, session, device });
}

function assertCompatibleFlash(info, device = DEVICES.puck) {
  const flashId = info.flashId >>> 0;
  const capacity = (flashId >>> 16) & 0xff;
  const type = (flashId >>> 8) & 0xff;
  const manufacturer = flashId & 0xff;
  if (info.chipName && info.chipName !== device.chip) {
    throw new Error(`This is an ${info.chipName}, not a ${device.device} (${device.chip}). ` +
      "Check you picked the right device. Nothing was written.");
  }
  if (capacity !== device.capacityCode || type === 0xff || manufacturer === 0x00 || manufacturer === 0xff) {
    throw new Error(
      `This ${device.word} has an unexpected flash chip (ID 0x${flashId.toString(16)}). Nothing was written.`);
  }
}

// Write the plan steps from session.nextStep on, tracking progress across steps.
async function executeSteps({ steps, session, ui, deps, signal }) {
  const total = steps.reduce((n, s) => n + s.data.length, 0);
  let base = steps.slice(0, session.nextStep).reduce((n, s) => n + s.data.length, 0);
  ui.show("writing", { total });
  while (session.nextStep < steps.length) {
    const step = steps[session.nextStep];
    session.writeStarted = true;
    await deps.writeImagesVerified(session.conn.loader, [{ address: step.address, data: step.data }], {
      signal,
      onProgress: (done, _t, label) => ui.progress(base + done, total, step.label ?? label),
    });
    base += step.data.length;
    session.nextStep++;
    ui.progress(base, total, step.label);
  }
}

// Restart the puck after a verified write. `latchHold` decides what the restart does:
// true keeps the power latch held, so OpenPuck starts by itself; false clears the hold
// OpenPuck leaves behind, so the restored original software can switch the puck off
// (the puck switches off at the reset and the user presses the power button).
async function finishUp({ session, ui, deps, details, latchHold, device = DEVICES.puck }) {
  ui.show("finishing", {});
  const notes = [];
  const why = (e) => (e && e.message ? e.message : String(e));
  if (device.hasLatch) {
    try {
      await deps.setLatchHold(session.conn.loader, latchHold);
    } catch (e) {
      notes.push(`couldn't ${latchHold ? "set" : "clear"} the power latch hold: ${why(e)}`);
    }
  }
  try {
    await deps.resetToApp(session.conn.transport);
  } catch (e) {
    // Everything is written and checked, so this is not a failure. Without the hold the
    // reset powers the puck off, and it drops off USB before the reset pulse ends.
    notes.push(`the puck disconnected while restarting: ${why(e)}`);
  }
  await deps.safeDisconnect(session.conn.transport);
  session.conn = null;
  ui.cue("done");
  ui.show("done", notes.length ? { ...details, message: notes.join("; ") } : details);
}

// Report a failure. Before any write the puck is reset so it returns to normal.
async function fail(error, { session, ui, deps, resume }) {
  const writeStarted = session.writeStarted;
  const connected = session.conn;
  if (connected && !writeStarted) {
    try { await deps.resetToApp(connected.transport); } catch (_) { /* best effort */ }
    await deps.safeDisconnect(connected.transport);
    session.conn = null;
  }
  const message = error && error.message ? error.message : String(error);
  ui.cue("error");
  ui.show("error", {
    message,
    aborted: !!error && error.name === "AbortError",
    writeStarted,
    dontUnplug: writeStarted,
    pointToRestore: writeStarted,
    canRetry: true,
  });
  return {
    ok: false,
    error,
    writeStarted,
    resume: writeStarted && session.conn && resume ? resume : null,
  };
}

/**
 * The full install: verify firmware, connect, back up, write, verify, reset.
 * Nothing is written before the backup is verified, checked and the user has
 * confirmed it is saved. Never throws; resolves with a result object.
 * @param {{ui: object, deps: object, signal?: AbortSignal, now?: () => Date, device?: object}} options
 *   `device` is one of DEVICES (default: the Life Puck).
 * @returns {Promise<{ok: true, fileName: string, backupSha256: string} |
 *   {ok: false, error: Error, writeStarted: boolean, resume: (null|(() => Promise<object>))}>}
 */
export async function runInstall({ ui, deps, signal, now = () => new Date(), device = DEVICES.puck }) {
  const session = { conn: null, writeStarted: false, nextStep: 0 };
  let steps = null;
  let doneInfo = null;

  const rest = async () => {
    try {
      await executeSteps({ steps, session, ui, deps, signal });
      await finishUp({
        session, ui, deps, latchHold: true, device,
        details: { kind: "install", ...doneInfo, startsByItself: true },
      });
      return { ok: true, ...doneInfo };
    } catch (e) {
      return fail(e, { session, ui, deps, resume: rest });
    }
  };

  try {
    ui.show("firmware", {});
    const firmware = await deps.fetchFirmware(device);
    ui.show("connect", { version: firmware.manifest.version });
    const port = await pickPort({ ui, deps, device, details: { version: firmware.manifest.version } });
    await connectDevice(port, { ui, deps, signal, session, device });

    ui.show("prepare", {});
    const info = await deps.prepareFlash(session.conn.loader);
    assertCompatibleFlash(info, device);

    ui.show("backup", {});
    const backup = await deps.readFlashVerified(session.conn.loader, 0, device.flashSize, {
      signal,
      onProgress: (done, total) => ui.progress(done, total, "Reading your backup"),
    });
    const check = checkBackup(backup, device.flashSize);
    if (!check.ok) {
      throw new Error(`The backup doesn't look right (${check.problems.join("; ")}). Nothing was written.`);
    }

    const fileName = backupFileName(info.mac, now(), device.backupPrefix);
    const backupSha256 = await deps.sha256Hex(backup);
    ui.show("save-backup", { fileName, sha256: backupSha256 });
    await ui.saveBackup(fileName, backup, backupSha256);
    await ui.confirmBackupSaved();
    // Only after the line above may anything be written or erased.

    const plan = planInstall({ backup, parts: firmware.parts, flashSize: device.flashSize });
    steps = plan.steps;
    doneInfo = { fileName, backupSha256, version: firmware.manifest.version, layoutChanged: plan.layoutChanged };
    return await rest();
  } catch (e) {
    return fail(e, { session, ui, deps, resume: null });
  }
}

/**
 * Restore a full backup file (4 MiB Life Puck, 16 MiB knob, 32 MiB AMOLED) to its device. Never throws.
 * @param {Uint8Array} fileBytes
 * @param {{ui: object, deps: object, signal?: AbortSignal, device?: object}} options
 *   `device` defaults to the one whose flash size matches the file (else the Life Puck).
 * @returns {Promise<{ok: true} | {ok: false, error: Error, writeStarted: boolean, resume: (null|(() => Promise<object>))}>}
 */
export async function runRestore(fileBytes, {
  ui, deps, signal, device = deviceForBackupSize(fileBytes?.length) ?? DEVICES.puck,
}) {
  const session = { conn: null, writeStarted: false, nextStep: 0 };
  const steps = [{ kind: "write", label: "Restoring your backup", address: 0, data: fileBytes }];

  const rest = async () => {
    try {
      await executeSteps({ steps, session, ui, deps, signal });
      await finishUp({
        session, ui, deps, latchHold: false, device,
        details: {
          kind: "restore",
          hint: device.hasLatch ? "If the puck stays off, press the power button."
            : `The ${device.word} restarts by itself.`,
        },
      });
      return { ok: true };
    } catch (e) {
      return fail(e, { session, ui, deps, resume: rest });
    }
  };

  try {
    const check = checkBackup(fileBytes, device.flashSize);
    if (!check.ok) {
      throw new Error(`This file isn't a full backup of the ${device.word} (${check.problems.join("; ")}). Nothing was written.`);
    }
    ui.show("connect", {});
    const port = await pickPort({ ui, deps, device });
    await connectDevice(port, { ui, deps, signal, session, device });
    ui.show("prepare", {});
    assertCompatibleFlash(await deps.prepareFlash(session.conn.loader), device);
    return await rest();
  } catch (e) {
    return fail(e, { session, ui, deps, resume: null });
  }
}
