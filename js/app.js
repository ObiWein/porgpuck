// Page wiring for index.html (install). Checks browser support first, then loads the flow
// (and esptool-js with it) only for supported browsers. No protocol logic lives here.
import { checkSupport } from "./support.js";
import { DEVICES, PICKER_FILTERS } from "./constants.js";
import { LINKS, createCues, createPortBridge, createView, el, guardUnload, wireLog } from "./ui.js";

const $ = (id) => document.getElementById(id);
const refs = { main: $("main"), status: $("status"), logBox: $("log") };
const cues = createCues();
const bridge = createPortBridge(navigator.serial, PICKER_FILTERS);
let controller = new AbortController();
let last = null;
let flow = null;
let deps = null;

const handlers = {
  cancel() { controller.abort(); bridge.cancel(); },
  retry() { return last?.resume ? resume() : run(); },
};
const view = createView({ mode: "install", refs, cues, bridge, handlers, setBusy: guardUnload() });
wireLog({ logBox: refs.logBox, copyButton: $("copy") });

async function finished(promise) {
  last = await promise;
  // After a failed write without a resume, starting over would back up a half-written puck.
  if (!last.ok && last.writeStarted && !last.resume) view.hideRetry();
}
// The device picked on the intro screen (Life Puck or Waveshare knob).
function chosenDevice() {
  const value = document.querySelector('input[name="device"]:checked')?.value;
  return DEVICES[value] ?? DEVICES.puck;
}
function run() {
  controller = new AbortController();
  const device = chosenDevice();
  view.setDevice(device);
  return finished(flow.runInstall({ ui: view, deps, signal: controller.signal, device }));
}
function resume() { return finished(last.resume()); }

async function main() {
  const support = checkSupport();
  if (!support.ok) {
    view.log(`unsupported: ${support.reason}`);
    view.showMessage("This browser can't install PorgPuck or PorgDial", [
      el("p", {}, support.message),
      support.reason === "mobile" ? null : el("p", {}, "Get ", el("a", { href: LINKS.firefox }, "Firefox"), " (free), then open this page in it. On Windows or Linux, Chrome and Edge work too."),
    ]);
    return;
  }
  try {
    flow = await import("./flow.js"); // only supported browsers load esptool-js
  } catch (e) {
    view.showMessage("The installer didn't load", [
      el("p", {}, `Please reload the page. (${e.message})`),
    ]);
    return;
  }
  deps = flow.defaultDeps({ serial: navigator.serial, requestPort: bridge.requestPort });
  $("intro").hidden = false;
  $("steps").hidden = false;
  $("ack").addEventListener("change", () => { $("start").disabled = !$("ack").checked; });
  // The guide button and the power-button sound note follow the device choice.
  const onDevice = () => {
    const device = chosenDevice();
    $("guide-link").href = device.guide;
    $("guide-link").textContent = `${device.product} guide`;
    $("sound-note").hidden = !device.hasLatch;
  };
  document.querySelectorAll('input[name="device"]').forEach((r) => r.addEventListener("change", onDevice));
  onDevice();
  $("start").addEventListener("click", () => { cues.unlock(); run(); });
}
main();
