"use strict";
// Shows the photos chosen in the admin panel.
try {
  const photo = JSON.parse(localStorage.getItem("custom-splash") || '""');
  const logo = JSON.parse(localStorage.getItem("custom-logo") || '""');
  if (photo.startsWith("data:image/")) document.body.style.backgroundImage = `url("${photo}")`;
  if (logo.startsWith("data:image/")) {
    const box = document.getElementById("logo");
    box.src = logo;
    box.hidden = false;
  }
} catch {
  /* the forest stays */
}
