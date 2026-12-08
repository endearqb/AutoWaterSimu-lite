import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { installIconSprite } from "./sprite";
import Manual from "./Manual";

installIconSprite();
// The host theme puts its dark tokens on body[data-ds-dark-theme], as DSH does.
const system = window.matchMedia("(prefers-color-scheme: dark)");
function App() {
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem("aw-manual-theme");
    return saved ? saved === "dark" : system.matches;
  });
  useEffect(() => {
    document.body.toggleAttribute("data-ds-dark-theme", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  }, [dark]);
  return <Manual dark={dark} setDark={(d) => { localStorage.setItem("aw-manual-theme", d ? "dark" : "light"); setDark(d); }} />;
}
createRoot(document.getElementById("root")!).render(<App />);
