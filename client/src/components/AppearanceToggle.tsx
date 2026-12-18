import { useEffect, useState } from "react";
import { applyAppearance, readAppearance, type Appearance } from "../lib/appearance";

const OPTIONS: { value: Appearance; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "Auto" },
];

export function AppearanceToggle() {
  const [choice, setChoice] = useState<Appearance>(readAppearance);

  useEffect(() => {
    applyAppearance(choice);
    if (choice !== "system") return undefined;
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    const follow = () => applyAppearance("system");
    media?.addEventListener("change", follow);
    return () => media?.removeEventListener("change", follow);
  }, [choice]);

  return (
    <div className="segmented" role="group" aria-label="Appearance">
      {OPTIONS.map((option) => (
        <button key={option.value} type="button" aria-pressed={choice === option.value} onClick={() => setChoice(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}
