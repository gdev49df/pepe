"use strict";
// ExLauncher installs new versions by itself.

const UPDATE_TRIED = "updateTried";

async function installUpdate() {
  $("update-screen").hidden = false;
  try {
    await invoke("install_update");
  } finally {
    // On success the launcher has already closed and started again.
    $("update-screen").hidden = true;
  }
}

/** At the start a new version installs at once; later only a button appears. */
async function lookForUpdate(atStart) {
  const version = await invoke("check_update").catch(() => null);
  $("update-button").hidden = !version;
  // One automatic try per version, so that a failing update cannot repeat forever.
  if (!version || !atStart || localStorage.getItem(UPDATE_TRIED) === version) return;
  localStorage.setItem(UPDATE_TRIED, version);
  await guard(installUpdate);
}

$("update-button").addEventListener("click", () => guard(installUpdate));
lookForUpdate(true);
setInterval(() => lookForUpdate(false), 60 * 60_000);
