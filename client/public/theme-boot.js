// Apply the saved appearance before the first paint, so dark mode does not flash light.
(function () {
  var choice = "system";
  try {
    choice = localStorage.getItem("nerdpoll.appearance") || "system";
  } catch (error) {
    // Storage can be blocked. Follow the system setting.
  }
  var dark = choice === "dark" || (choice !== "light" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
})();
